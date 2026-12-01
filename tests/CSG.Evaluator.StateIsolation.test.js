import { ADDITION, Brush, Evaluator, INTERSECTION, SUBTRACTION } from '../src';
import { BoxGeometry, BufferAttribute, Material } from 'three';

// creates two overlapping boxes so every operation produces a non-empty result
function createBrushes( withUV = true ) {

	const geo1 = new BoxGeometry();
	const geo2 = new BoxGeometry();
	if ( ! withUV ) {

		geo1.deleteAttribute( 'uv' );
		geo2.deleteAttribute( 'uv' );

	}

	const brush1 = new Brush( geo1 );
	const brush2 = new Brush( geo2 );
	brush2.position.set( 0.5, 0.5, 0.5 );
	brush1.updateMatrixWorld();
	brush2.updateMatrixWorld();
	return [ brush1, brush2 ];

}

// verifies that every group references an existing material and that the group ranges
// exactly cover the index buffer without gaps or overlaps.
function expectGroupsAndMaterialsToMatch( brush, expectedAttributes ) {

	const geometry = brush.geometry;
	const materials = Array.isArray( brush.material ) ? brush.material : [ brush.material ];

	// every materialIndex must point at an existing material
	for ( const group of geometry.groups ) {

		expect( group.materialIndex ).toBeGreaterThanOrEqual( 0 );
		expect( group.materialIndex ).toBeLessThan( materials.length );

	}

	// group ranges have to be contiguous and cover the full draw range
	let expectedStart = 0;
	let groupedCount = 0;
	for ( const group of geometry.groups ) {

		expect( group.start ).toBe( expectedStart );
		expectedStart += group.count;
		groupedCount += group.count;

	}

	expect( groupedCount ).toBe( geometry.index.count );
	expect( geometry.drawRange.count ).toBe( geometry.index.count );

	// only the requested attributes may be present and every one has to match the
	// vertex count of the position attribute
	const attributeKeys = Object.keys( geometry.attributes ).sort();
	expect( attributeKeys ).toEqual( [ ...expectedAttributes ].sort() );
	const vertexCount = geometry.attributes.position.count;
	for ( const key of attributeKeys ) {

		expect( geometry.attributes[ key ].count ).toBe( vertexCount );

	}

}

describe( 'Evaluator state isolation', () => {

	it( 'should not leak stale builder state when target count shrinks and attributes are removed.', () => {

		const evaluator = new Evaluator();

		// first call with three targets and the full default attribute set (includes uv)
		const [ brush1, brush2 ] = createBrushes( true );
		const targets1 = [ new Brush(), new Brush(), new Brush() ];
		const results1 = evaluator.evaluate(
			brush1,
			brush2,
			[ SUBTRACTION, INTERSECTION, ADDITION ],
			targets1,
		);

		expect( evaluator.geometryBuilders.length ).toBe( 3 );
		results1.forEach( result => {

			expectGroupsAndMaterialsToMatch( result, [ 'position', 'normal', 'uv' ] );

		} );

		// second call with a single target, a narrower attribute list and geometry that
		// does not have the removed `uv` attribute at all
		evaluator.attributes = [ 'position', 'normal' ];
		const [ brush3, brush4 ] = createBrushes( false );
		const target2 = new Brush();

		expect( () => evaluator.evaluate( brush3, brush4, SUBTRACTION, target2 ) ).not.toThrow();
		expectGroupsAndMaterialsToMatch( target2, [ 'position', 'normal' ] );

	} );

	it( 'should re-add attributes that were removed from the list then added back.', () => {

		const evaluator = new Evaluator();

		// narrow the attribute set first so the builders never contain uv
		evaluator.attributes = [ 'position', 'normal' ];
		const [ brush1, brush2 ] = createBrushes( false );
		const result1 = evaluator.evaluate( brush1, brush2, SUBTRACTION, new Brush() );
		expect( Object.keys( result1.geometry.attributes ).sort() ).toEqual( [ 'normal', 'position' ] );

		// expand the attribute set again - the reused builders have to pick uv back up
		evaluator.attributes = [ 'position', 'normal', 'uv' ];
		const [ brush3, brush4 ] = createBrushes( true );
		const result2 = evaluator.evaluate( brush3, brush4, SUBTRACTION, new Brush() );
		expectGroupsAndMaterialsToMatch( result2, [ 'position', 'normal', 'uv' ] );

	} );

	it( 'should keep multi-target results independent when targets have different pre-existing geometry state.', () => {

		const evaluator = new Evaluator();
		const [ brush1, brush2 ] = createBrushes( true );

		// target A carries a stale custom attribute and an out-of-range group while
		// target B carries a single material and different groups
		const targetA = new Brush();
		targetA.geometry.setAttribute( 'custom', new BufferAttribute( new Float32Array( 12 ), 3 ) );
		targetA.geometry.addGroup( 0, 3, 7 );

		const targetB = new Brush();
		targetB.material = new Material();
		targetB.geometry.addGroup( 0, 6, 3 );
		targetB.geometry.addGroup( 6, 6, 9 );

		const results = evaluator.evaluate(
			brush1,
			brush2,
			[ SUBTRACTION, INTERSECTION ],
			[ targetA, targetB ],
		);

		expect( results ).toHaveLength( 2 );
		results.forEach( result => {

			// the stale custom attribute must have been trimmed and both results must
			// contain internally consistent groups and materials
			expectGroupsAndMaterialsToMatch( result, [ 'position', 'normal', 'uv' ] );
			expect( result.geometry.attributes.custom ).toBeUndefined();

		} );

		// the two results must not share the same geometry or material containers
		expect( results[ 0 ].geometry ).not.toBe( results[ 1 ].geometry );
		expect( results[ 0 ].material ).not.toBe( results[ 1 ].material );

	} );

	it( 'should not share mutable intermediate state between builders of a multi-target call.', () => {

		const evaluator = new Evaluator();
		const [ brush1, brush2 ] = createBrushes( true );
		const targets = [ new Brush(), new Brush() ];

		evaluator.evaluate( brush1, brush2, [ SUBTRACTION, INTERSECTION ], targets );

		const [ builderA, builderB ] = evaluator.geometryBuilders;
		expect( builderA ).not.toBe( builderB );
		expect( builderA.attributeData ).not.toBe( builderB.attributeData );
		expect( builderA.groupIndices ).not.toBe( builderB.groupIndices );
		expect( builderA.forwardIndexMap ).not.toBe( builderB.forwardIndexMap );
		expect( builderA.invertedIndexMap ).not.toBe( builderB.invertedIndexMap );
		expect( builderA.interpolatedFields ).not.toBe( builderB.interpolatedFields );

		// each target must have produced its own complete attribute buffers
		targets.forEach( target => {

			expectGroupsAndMaterialsToMatch( target, [ 'position', 'normal', 'uv' ] );

		} );

	} );

	it( 'should produce consistent groups and materials when toggling useGroups across calls.', () => {

		const evaluator = new Evaluator();
		const [ brush1, brush2 ] = createBrushes( true );

		evaluator.useGroups = true;
		const grouped = evaluator.evaluate( brush1, brush2, SUBTRACTION, new Brush() );
		expect( Array.isArray( grouped.material ) ).toBe( true );
		expectGroupsAndMaterialsToMatch( grouped, [ 'position', 'normal', 'uv' ] );

		evaluator.useGroups = false;
		const ungrouped = evaluator.evaluate( brush1, brush2, SUBTRACTION, new Brush() );
		expect( Array.isArray( ungrouped.material ) ).toBe( false );
		expect( ungrouped.geometry.groups ).toHaveLength( 1 );
		expectGroupsAndMaterialsToMatch( ungrouped, [ 'position', 'normal', 'uv' ] );

		// switching back must not retain the single-group state
		evaluator.useGroups = true;
		const regrouped = evaluator.evaluate( brush1, brush2, SUBTRACTION, new Brush() );
		expect( Array.isArray( regrouped.material ) ).toBe( true );
		expectGroupsAndMaterialsToMatch( regrouped, [ 'position', 'normal', 'uv' ] );

	} );

	it( 'should produce consistent groups and materials when toggling consolidateGroups and removeUnusedMaterials.', () => {

		const evaluator = new Evaluator();
		const [ brush1, brush2 ] = createBrushes( true );

		evaluator.consolidateGroups = false;
		evaluator.removeUnusedMaterials = false;
		const full = evaluator.evaluate( brush1, brush2, SUBTRACTION, new Brush() );
		expectGroupsAndMaterialsToMatch( full, [ 'position', 'normal', 'uv' ] );
		const fullGroupCount = full.geometry.groups.length;

		evaluator.consolidateGroups = true;
		evaluator.removeUnusedMaterials = true;
		const consolidated = evaluator.evaluate( brush1, brush2, SUBTRACTION, new Brush() );
		expectGroupsAndMaterialsToMatch( consolidated, [ 'position', 'normal', 'uv' ] );
		expect( consolidated.geometry.groups.length ).toBeLessThanOrEqual( fullGroupCount );

		// keeping unused materials leaves extra material slots but every group index
		// still has to resolve to a real material
		evaluator.removeUnusedMaterials = false;
		const withUnused = evaluator.evaluate( brush1, brush2, SUBTRACTION, new Brush() );
		expectGroupsAndMaterialsToMatch( withUnused, [ 'position', 'normal', 'uv' ] );
		expect( withUnused.material.length ).toBeGreaterThanOrEqual( withUnused.geometry.groups.length );

	} );

	it( 'should reset group indices and index maps on every call when configuration changes.', () => {

		const evaluator = new Evaluator();
		const [ brush1, brush2 ] = createBrushes( true );

		// first call with two targets populates both builders' group and index structures
		const targets1 = [ new Brush(), new Brush() ];
		evaluator.evaluate( brush1, brush2, [ SUBTRACTION, INTERSECTION ], targets1 );

		// second call with a single target reuses the first builder slot. The internal index
		// maps are cleared before and after every operation so vertex de-duplication starts
		// fresh, and the group buffers are reset so no entries from the first call survive
		// into the rebuilt geometry.
		const target2 = new Brush();
		evaluator.evaluate( brush1, brush2, SUBTRACTION, target2 );

		const reusedBuilder = evaluator.geometryBuilders[ 0 ];
		expect( reusedBuilder.forwardIndexMap.size ).toBe( 0 );
		expect( reusedBuilder.invertedIndexMap.size ).toBe( 0 );
		expectGroupsAndMaterialsToMatch( target2, [ 'position', 'normal', 'uv' ] );

		// the reused-evaluator result has to be identical to one produced by a fresh
		// evaluator, proving no stale group or vertex data leaked across calls
		const freshResult = new Evaluator().evaluate( brush1, brush2, SUBTRACTION, new Brush() );
		expect( target2.geometry.index.count ).toBe( freshResult.geometry.index.count );
		expect( target2.geometry.attributes.position.count ).toBe( freshResult.geometry.attributes.position.count );
		expect( target2.geometry.groups ).toEqual( freshResult.geometry.groups );
		expect( Array.from( target2.geometry.index.array ) ).toEqual(
			Array.from( freshResult.geometry.index.array ),
		);
		expect( Array.from( target2.geometry.attributes.position.array ) ).toEqual(
			Array.from( freshResult.geometry.attributes.position.array ),
		);

	} );

	it( 'should leave inactive builders untouched when fewer targets are provided.', () => {

		const evaluator = new Evaluator();
		const [ brush1, brush2 ] = createBrushes( true );

		evaluator.evaluate(
			brush1,
			brush2,
			[ SUBTRACTION, INTERSECTION ],
			[ new Brush(), new Brush() ],
		);
		const inactiveBuilder = evaluator.geometryBuilders[ 1 ];
		const snapshotKeys = Object.keys( inactiveBuilder.attributeData );

		// run a second, unrelated single-target call with a narrowed attribute set on
		// geometry missing `uv`. If the inactive builder were still passed into the
		// operation its stale `uv` buffer would make the call throw - the active slice
		// must be isolated from builders beyond the current target count.
		evaluator.attributes = [ 'position', 'normal' ];
		const [ brush3, brush4 ] = createBrushes( false );
		let result;
		expect( () => {

			result = evaluator.evaluate( brush3, brush4, SUBTRACTION, new Brush() );

		} ).not.toThrow();

		// the inactive builder was not re-initialized or written to
		expect( Object.keys( inactiveBuilder.attributeData ) ).toEqual( snapshotKeys );
		expect( evaluator.geometryBuilders[ 0 ] ).not.toBe( inactiveBuilder );
		expectGroupsAndMaterialsToMatch( result, [ 'position', 'normal' ] );

	} );

} );
