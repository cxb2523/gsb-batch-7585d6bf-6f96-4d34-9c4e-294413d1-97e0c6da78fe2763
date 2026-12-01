/**
 * spectator-reconnect.test.js
 *
 * Integration tests for socket-granular spectator registration.
 *
 * The spectator registry keys each (game, user) pair to the ONE socket that
 * currently owns the registration.  When the same user reconnects with a new
 * socket:
 *
 *   1. the new record replaces the old one (the list stays deduplicated by
 *      userId, still shaped { userId, username, joinedAt });
 *   2. the old socket is forced out of the game room so it stops receiving
 *      room broadcasts (no ghost entries);
 *   3. a late `disconnect` from the replaced (stale) socket must NOT delete
 *      the new connection's registration.
 *
 * These tests reproduce the original defect where registration was keyed by
 * userId alone and disconnect cleanup deleted by userId, so a stale socket's
 * disconnect wiped the freshly reconnected spectator.  They also re-assert the
 * surrounding guarantees: unfiltered state for spectators, action rejection,
 * and hidden-information filtering for players.
 *
 * Runs entirely on the in-memory SQLite DB and the ephemeral test server —
 * no external services.
 */

'use strict';

const { startServer, stopServer } = require('./helpers/server');
const { connectSocket, disconnectSocket, waitFor, emitAck } = require('./helpers/socket');

let server;

beforeAll(async () => {
  server = await startServer();
}, 15_000);
afterAll(async () => {
  await stopServer(server);
}, 10_000);

beforeEach(() => {
  const db = require('../../src/database');
  db.db.exec('DELETE FROM game_players; DELETE FROM games; DELETE FROM users;');
});

let _openSockets = [];
afterEach(async () => {
  await Promise.all(_openSockets.map(disconnectSocket));
  _openSockets = [];
});

async function register(username, password = 'pass1234') {
  const res = await server.api.post('/api/auth/register').send({ username, password }).expect(201);
  return res.body;
}

async function connect(token) {
  const s = await connectSocket(server.url, token);
  _openSockets.push(s);
  return s;
}

const authed = (token) => ({ Authorization: `Bearer ${token}` });

/** Emit a game:action and resolve once the emitter sees its own game:update. */
async function action(socket, payload) {
  const upd = waitFor(socket, 'game:update');
  socket.emit('game:action', payload);
  return upd;
}

function restSpectatorList(gameId, user) {
  return server.api
    .get(`/api/games/${gameId}/spectators`)
    .set(authed(user.token))
    .expect(200)
    .then((res) => res.body.spectators);
}

/**
 * Attach persistent collectors for room-broadcast events.  Unlike waitFor()
 * these keep listening across many emits, which is required to prove the
 * replaced socket stops receiving broadcasts after it is kicked from the room.
 */
function collect(socket) {
  const events = [];
  for (const name of ['game:update', 'game:state', 'chat:message']) {
    socket.on(name, (data) => events.push({ name, data }));
  }
  return events;
}

/** Settled wall-clock wait — disconnect/leave processing is server-side async. */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolve the socket whose player currently holds the turn.  Battleship picks
 * the first shooter at random after both players commit, so tests must not
 * hard-code Alice — derive the active shooter from the live state instead.
 */
async function currentPlayerSocket(gameId, alice, bob, aliceSock, bobSock) {
  const res = await server.api.get(`/api/games/${gameId}`).set(authed(alice.token)).expect(200);
  const idx = res.body.state.turnState.currentPlayerIndex;
  const currentUserId = res.body.state.players[idx].userId;
  return currentUserId === alice.user.id ? aliceSock : bobSock;
}

/** Fire a guaranteed-in-bounds shot as whoever currently holds the turn. */
async function fireValidShot(gameId, alice, bob, aliceSock, bobSock, cell = { x: 0, y: 0 }) {
  const shooter = await currentPlayerSocket(gameId, alice, bob, aliceSock, bobSock);
  const upd = waitFor(shooter, 'game:update');
  shooter.emit('game:action', { action: 'fireShot', cell });
  return upd;
}

// Standard non-overlapping Battleship layouts (copied from spectator.test.js).
const ALICE_SHIPS = [
  { shipId: 'carrier', origin: { x: 0, y: 0 }, orientation: 'horizontal' },
  { shipId: 'battleship', origin: { x: 0, y: 2 }, orientation: 'horizontal' },
  { shipId: 'cruiser', origin: { x: 0, y: 4 }, orientation: 'horizontal' },
  { shipId: 'submarine', origin: { x: 0, y: 6 }, orientation: 'horizontal' },
  { shipId: 'destroyer', origin: { x: 0, y: 8 }, orientation: 'horizontal' },
];
const BOB_SHIPS = [
  { shipId: 'carrier', origin: { x: 9, y: 0 }, orientation: 'vertical' },
  { shipId: 'battleship', origin: { x: 7, y: 0 }, orientation: 'vertical' },
  { shipId: 'cruiser', origin: { x: 5, y: 5 }, orientation: 'vertical' },
  { shipId: 'submarine', origin: { x: 3, y: 5 }, orientation: 'vertical' },
  { shipId: 'destroyer', origin: { x: 7, y: 5 }, orientation: 'vertical' },
];

/**
 * Bootstrap an in-progress Battleship game with two players logged in and
 * their fleets placed.  Returns { gameId, alice, bob, aliceSock, bobSock }.
 */
async function setupBattleship() {
  const alice = await register('alice');
  const bob = await register('bob');

  const createRes = await server.api
    .post('/api/games')
    .set(authed(alice.token))
    .send({ name: 'reconnect-bs', gameType: 'battleship' })
    .expect(201);
  const gameId = createRes.body.gameId;

  await server.api.post(`/api/games/${gameId}/join`).set(authed(alice.token)).expect(200);
  await server.api.post(`/api/games/${gameId}/join`).set(authed(bob.token)).expect(200);

  const aliceSock = await connect(alice.token);
  const bobSock = await connect(bob.token);
  await emitAck(aliceSock, 'join_game', gameId);
  await emitAck(bobSock, 'join_game', gameId);

  const aliceStart = waitFor(aliceSock, 'game:update');
  const bobStart = waitFor(bobSock, 'game:update');
  aliceSock.emit('game:start');
  await aliceStart;
  await bobStart;

  for (const s of ALICE_SHIPS) await action(aliceSock, { action: 'placeShip', ...s });
  for (const s of BOB_SHIPS) await action(bobSock, { action: 'placeShip', ...s });
  await action(aliceSock, { action: 'commitPlacement' });
  await action(bobSock, { action: 'commitPlacement' });

  return { gameId, alice, bob, aliceSock, bobSock };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Reconnection — the registry must converge on the newest socket
// ─────────────────────────────────────────────────────────────────────────────

describe('spectator reconnection (socket-granular registration)', () => {
  test('same user reconnecting on a new socket replaces the record and kicks the old socket from the room', async () => {
    const { gameId, alice, bob, aliceSock, bobSock } = await setupBattleship();
    const charlie = await register('charlie');

    // First connection spectates.
    const oldSock = await connect(charlie.token);
    await emitAck(oldSock, 'spectate', gameId);
    const oldEvents = collect(oldSock);

    let list = await restSpectatorList(gameId, alice);
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual({
      userId: charlie.user.id,
      username: 'charlie',
      joinedAt: expect.any(Number),
    });

    // Reconnect: a brand-new socket for the SAME user spectates the same game.
    const newSock = await connect(charlie.token);
    const newState = waitFor(newSock, 'game:state');
    await emitAck(newSock, 'spectate', gameId);
    const { state } = await newState;

    // The list stays deduplicated by userId — one entry, still the same shape.
    list = await restSpectatorList(gameId, alice);
    expect(list).toHaveLength(1);
    expect(list[0].userId).toBe(charlie.user.id);
    expect(list[0].username).toBe('charlie');
    expect(typeof list[0].joinedAt).toBe('number');

    // The new socket is a fully-fledged spectator: unfiltered state, no
    // action decorations.
    expect(state.spectators).toHaveLength(1);
    expect(state.spectators[0].userId).toBe(charlie.user.id);
    for (const p of state.players) expect(p.ships).toHaveLength(5);
    expect(state.validActions).toBeUndefined();
    expect(state.actionDescriptors).toBeUndefined();

    // The old socket must have been forced out of the room: a subsequent room
    // broadcast reaches the new socket but never the stale one.
    const newEvents = collect(newSock);
    const updateForNew = waitFor(newSock, 'game:update');
    await fireValidShot(gameId, alice, bob, aliceSock, bobSock);
    await updateForNew;
    await delay(50);

    expect(newEvents.some((e) => e.name === 'game:update')).toBe(true);
    expect(oldEvents.map((e) => e.name)).not.toContain('game:update');
    expect(oldEvents.map((e) => e.name)).not.toContain('game:state');

    // Still exactly one deduplicated spectator entry pointing at the user.
    list = await restSpectatorList(gameId, alice);
    expect(list).toHaveLength(1);
    expect(list[0].userId).toBe(charlie.user.id);
  });

  test("stale socket's late disconnect does not remove the new connection, which keeps receiving game:update", async () => {
    const { gameId, alice, bob, aliceSock, bobSock } = await setupBattleship();
    const charlie = await register('charlie');

    // Original spectator connection.
    const oldSock = await connect(charlie.token);
    await emitAck(oldSock, 'spectate', gameId);

    // Reconnect on a fresh socket; the old one is replaced but stays open for
    // now (it will deliver a deliberately delayed disconnect afterwards).
    const newSock = await connect(charlie.token);
    await emitAck(newSock, 'spectate', gameId);

    // The stale socket finally notices its dead transport and disconnects.
    // Under the old code this deleted the spectator row by userId, wiping the
    // still-connected new socket's registration.
    await disconnectSocket(oldSock);
    _openSockets = _openSockets.filter((s) => s !== oldSock);
    await delay(50);

    let list = await restSpectatorList(gameId, alice);
    expect(list).toHaveLength(1);
    expect(list[0].userId).toBe(charlie.user.id);

    // The surviving new socket must still be in the room and receive the next
    // broadcast — this is the exact failure the reconnect fix targets.
    const update = await fireValidShot(gameId, alice, bob, aliceSock, bobSock);
    expect(update.state).toBeDefined();
    expect(update.state.spectators).toHaveLength(1);
    expect(update.state.spectators[0].userId).toBe(charlie.user.id);
  });

  test('unspectate from the owning socket clears the registration; a stale socket cannot', async () => {
    const { gameId, alice } = await setupBattleship();
    const charlie = await register('charlie');

    const oldSock = await connect(charlie.token);
    await emitAck(oldSock, 'spectate', gameId);

    const newSock = await connect(charlie.token);
    await emitAck(newSock, 'spectate', gameId);

    // The replaced socket is no longer the owner: its unspectate is a no-op.
    oldSock.emit('unspectate');
    await delay(50);
    let list = await restSpectatorList(gameId, alice);
    expect(list).toHaveLength(1);

    // Only the currently registered socket can tear the registration down.
    newSock.emit('unspectate');
    await delay(50);
    list = await restSpectatorList(gameId, alice);
    expect(list).toEqual([]);
  });

  test('disconnecting the owning socket clears the spectator list', async () => {
    const { gameId, alice } = await setupBattleship();
    const charlie = await register('charlie');

    const sock = await connect(charlie.token);
    await emitAck(sock, 'spectate', gameId);
    expect(await restSpectatorList(gameId, alice)).toHaveLength(1);

    await disconnectSocket(sock);
    _openSockets = _openSockets.filter((s) => s !== sock);
    await delay(50);

    expect(await restSpectatorList(gameId, alice)).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Re-asserted guarantees after the registry change
// ─────────────────────────────────────────────────────────────────────────────

describe('spectator guarantees preserved across reconnects', () => {
  test('reconnected spectator action is still rejected with game:error', async () => {
    const { gameId } = await setupBattleship();
    const charlie = await register('charlie');

    const oldSock = await connect(charlie.token);
    await emitAck(oldSock, 'spectate', gameId);
    const newSock = await connect(charlie.token);
    await emitAck(newSock, 'spectate', gameId);

    const errorPromise = waitFor(newSock, 'game:error');
    newSock.emit('game:action', { action: 'fireShot', cell: { x: 0, y: 0 } });
    const err = await errorPromise;
    expect(err.message).toMatch(/spectators cannot take actions/i);
  });

  test('reconnected spectator chat is still tagged senderRole=spectator by the server', async () => {
    const { gameId, aliceSock } = await setupBattleship();
    const charlie = await register('charlie');

    const oldSock = await connect(charlie.token);
    await emitAck(oldSock, 'spectate', gameId);
    const newSock = await connect(charlie.token);
    await emitAck(newSock, 'spectate', gameId);

    const aliceSees = waitFor(aliceSock, 'chat:message');
    newSock.emit('chat:message', { text: 'nice shot' });
    const msg = await aliceSees;
    expect(msg.username).toBe('charlie');
    expect(msg.senderRole).toBe('spectator');
  });

  test('player view remains hidden-information filtered while the spectator sees everything', async () => {
    const { gameId, alice, bob, aliceSock, bobSock } = await setupBattleship();
    const charlie = await register('charlie');
    const charlieSock = await connect(charlie.token);
    await emitAck(charlieSock, 'spectate', gameId);

    // A fresh room broadcast: the spectator's copy carries both fleets...
    const spectatorUpdate = waitFor(charlieSock, 'game:update');
    const aliceUpdate = waitFor(aliceSock, 'game:update');
    await fireValidShot(gameId, alice, bob, aliceSock, bobSock);
    const specPayload = await spectatorUpdate;
    const alicePayload = await aliceUpdate;

    for (const p of specPayload.state.players) {
      expect(Array.isArray(p.ships)).toBe(true);
      expect(p.ships).toHaveLength(5);
    }

    // ...while Alice (a player) must not receive Bob's ship layout.
    const aliceBob = alicePayload.state.players.find((p) => p.userId === bob.user.id);
    const aliceSelf = alicePayload.state.players.find((p) => p.userId === alice.user.id);
    expect('ships' in aliceBob).toBe(false);
    expect(aliceSelf.ships).toHaveLength(5);
  });
});
