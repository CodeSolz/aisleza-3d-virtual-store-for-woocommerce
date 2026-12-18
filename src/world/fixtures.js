/**
 * Fixtures: furniture an add-on builds into the store (a display table, a stand, a kiosk).
 *
 *   world.registerFixture( 'my-table', ( ctx ) => { … return { obstacles, zones, displays }; } );
 *
 * Builders run while the store is built, after the shelving, in the order they registered; one that must come
 * before or after the others says so: registerFixture( name, builder, { order: -10 } ) (lower first, 0 by itself).
 * ctx = { batch, group, M, L, S, opts, accent, zones, helpers, config, claimEnd } (see
 * docs/INTEGRATION-CONTRACT.md "Fixtures"). A builder returns, all optional:
 *   obstacles: floor rectangles { minX, maxX, minZ, maxZ } the shopper and trolley go around;
 *   zones:     stretches of wall { wall, from, to } that wall pictures added later leave clear;
 *   displays:  { key, slots, products } — product ids shown at the slot positions, stocked and
 *              clickable like shelf products, and listed for keyboard and screen-reader shoppers.
 * A builder that throws is left out (its parts and claimed shelf ends too); the store still opens.
 */
const registry = new Map();

/** Add (or replace) the fixture called name. Returns whether it was accepted. */
export function registerFixture( name, builder, { order } = {} ) {
	if ( typeof name !== 'string' || ! /^[a-z0-9-]{1,32}$/.test( name ) || typeof builder !== 'function' ) {
		return false;
	}
	registry.set( name, { builder, order: Number.isFinite( order ) ? order : 0 } );
	return true;
}

/** The registered fixtures, by their order, then as they registered. */
export function fixtures() {
	return Array.from( registry, ( [ name, f ] ) => ( { name, builder: f.builder, order: f.order } ) ).sort( ( a, b ) => a.order - b.order );
}

const finite = ( v ) => typeof v === 'number' && Number.isFinite( v );

/** A display's slots, kept only when every number is real: { x, y, z, rot, face, edge }. */
export function displaySlots( raw ) {
	return ( Array.isArray( raw ) ? raw : [] ).filter( ( s ) => s && [ s.x, s.y, s.z ].every( finite ) ).slice( 0, 24 ).map( ( s ) => ( {
		x: s.x,
		y: s.y,
		z: s.z,
		rot: finite( s.rot ) ? s.rot : 0,
		face: s.face === -1 ? -1 : 1,
		edge: finite( s.edge ) ? s.edge : s.z
	} ) );
}

/** A display from a builder, or null: { key, slots, products } with positive integer ids. */
export function displayOf( name, raw ) {
	if ( ! raw || typeof raw.key !== 'string' || ! /^[a-z0-9-]{1,40}$/.test( raw.key ) ) {
		return null;
	}
	const slots = displaySlots( raw.slots );
	const products = ( Array.isArray( raw.products ) ? raw.products : [] ).filter( ( id, i, all ) => Number.isInteger( id ) && id > 0 && all.indexOf( id ) === i ).slice( 0, slots.length );
	return slots.length && products.length ? { key: name + ':' + raw.key, slots, products } : null;
}
