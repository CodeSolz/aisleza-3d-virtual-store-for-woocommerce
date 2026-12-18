/**
 * What an add-on may change about the building (the store config's `building` key), checked. All optional:
 *
 *   side:     { depth, from, to } — a room for an add-on's structure behind the left wall. It opens into the
 *             walk-in area between the depths `from` and `to`, and goes `depth` metres back from the wall.
 *             That stretch of wall is free in every design; the rest of the store stays as it is.
 *             `beside` (metres, optional) keeps the wall after the opening free of pictures and screens, for
 *             something of yours that stands there.
 *   entrance: false — a front wall without the street doors.
 *
 * Returns { side: { depth, from, to, beside? } or null, entrance }. front: the depth where the aisles start.
 */
export function shapeOf( raw, front ) {
	const shape = raw && 'object' === typeof raw ? raw : {};
	const s = shape.side;
	let side = null;
	if ( s && [ s.depth, s.from, s.to ].every( ( v ) => Number.isFinite( v ) ) ) {
		const from = Math.max( 1.9, s.from ); // Past the corner tree.
		const to = Math.min( front - 0.45, s.to ); // Before the design's own left wall, along the aisles.
		if ( to - from >= 1.6 ) { // Room for the trolley.
			side = { depth: Math.max( 2, Math.min( 14, s.depth ) ), from, to };
			if ( s.beside > 0 ) {
				side.beside = Math.min( 3, s.beside );
			}
		}
	}
	return { side, entrance: false !== shape.entrance };
}
