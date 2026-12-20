/**
 * Whether a file of the pentest engine goes into the package and into the standalone executable. Its tests (the end-to-end
 * one that starts containers included), and what Python and its tools leave behind, stay out. `relativePath` is relative to the engine folder.
 *
 * The sandbox images are tagged by a hash of the files they are built from (src/harnesses/pentest/images.ts), and the packed
 * copy is the one an install computes those tags from. A file that an image's tag depends on must therefore be kept: if it was
 * dropped, an install would compute another tag than the one that was published, find no digest for it, and build the image
 * instead of downloading it. tests/harnesses/pentest/engine-package.test.ts holds the two together.
 */
export const keptInPackage = (relativePath: string): boolean => !/(^|[/\\])(tests|e2e|__pycache__|\.pytest_cache|\.venv|runs)([/\\]|$)/.test(relativePath);
