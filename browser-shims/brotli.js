// Browser-bundle stub for the `brotli` npm package.
// ===================================================
// `brotli` ships an Emscripten build that runs init-time code (a memory
// initializer that references Emscripten's `Browser` runtime) which throws
// outside Node. The self-contained browser bundle (dist/browser.js) therefore
// omits real brotli: these throw only IF called. brotli compression is rarely
// needed in-browser; if you do need it, consume the LIBRARY build
// (dist/index.js) through a bundler, which keeps the real package external.
const unavailable = () => {
  throw new Error(
    "brotli compression is unavailable in the self-contained browser bundle " +
      "(dist/browser.js). Use the library build (dist/index.js) with a bundler if you need it.",
  );
};
export const compress = unavailable;
export const decompress = unavailable;
export default { compress, decompress };
