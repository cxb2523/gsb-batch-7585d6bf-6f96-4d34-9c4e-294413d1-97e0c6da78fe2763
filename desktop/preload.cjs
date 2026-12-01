// What the page can ask of the desktop app: to listen for OSC messages on a port, to stop,
// to be handed each message that arrives, and to be told the addresses this computer has
// on its networks, which a sender needs; and to keep a recorded take. Loaded before the page, in a world of its own; the
// page sees only the functions below.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pulsrDesktop', {
  // Resolves to { ok, port }, or { ok: false, why }.
  listenOsc: (port) => ipcRenderer.invoke('osc:listen', port),
  closeOsc: () => ipcRenderer.invoke('osc:close'),
  // `handler` is called with each message: { address, args }.
  onOsc: (handler) => {
    ipcRenderer.on('osc', (_event, message) => handler(message));
  },
  // Resolves to a list of addresses such as "192.168.1.20", empty with no network.
  addresses: () => ipcRenderer.invoke('osc:addresses'),
  // Keeps a recorded take, { bytes, name, ending, text }, in the videos folder. Resolves to
  // { ok, path }, or { ok: false, why }.
  saveTake: (take) => ipcRenderer.invoke('take:save', take),
});
