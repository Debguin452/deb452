// Mirrors the client-side constants in app.js (THUMB_WORTH_IT_BYTES /
// THUMB_MAX_DIM) so the admin cleanup tool judges existing posts by the
// same "is a dedicated thumbnail worth it" rule new uploads use. Client and
// server code can't share an ES module across the browser/Worker boundary,
// so these two copies have to be kept in sync by hand.
export const THUMB_WORTH_IT_BYTES = 150 * 1024; // 150 KB
export const THUMB_MAX_DIM = 640;
