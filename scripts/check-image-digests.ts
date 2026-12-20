// Release gate for the sandbox images. When OmniWarrant publishes them, `image-digests.json` must hold a digest for each
// one: a release without them still works, but every install would build the images instead of pulling them, and the
// "pull only by a recorded digest" protection would do nothing (docs/SANDBOX.md). Run it before tagging a release:
//
//   bun scripts/check-image-digests.ts [file]
//
// With a file (the one the publishing workflow wrote, not yet committed) it checks that file instead of the committed
// one: that is how the workflow makes sure that what it hands over covers every image of the commit it published.
// With no registry in src/shared/identity.ts nothing is published, so there is nothing to check and it succeeds.
import { basename, resolve } from "node:path";
import { DIGESTS_FILE, missingDigests } from "../src/harnesses/pentest/images";
import { IMAGE_REGISTRY } from "../src/shared/identity";

export interface DigestCheck { ok: boolean; message: string }

/**
 * Whether the digests recorded under `root` (or in `file`, when one is named) cover every sandbox image of these sources,
 * for a build that publishes to `registry`.
 */
export function checkImageDigests(root: string, registry: string | undefined, file?: string): DigestCheck {
  if (!registry) {
    return { ok: true, message: "No image registry is set (IMAGE_REGISTRY in src/shared/identity.ts): the images are built on each machine, so no digests are needed." };
  }
  const name = basename(file ?? DIGESTS_FILE);
  const missing = missingDigests(root, file);
  if (missing.length) {
    return {
      ok: false,
      message: `${name} has no digest for: ${missing.join(", ")}.\n`
        + (file
          ? "The step before this one asked the registry for the digest of each published image and got none for these, so this file is not to be committed."
          : "Take them from the \"Pentest sandbox images\" workflow run of the commit being released (its job summary and the image-digests artifact), and record them with bun scripts/image-publish.ts record <file>."),
    };
  }
  return { ok: true, message: `${name} has a digest for every sandbox image.` };
}

if (import.meta.main) {
  const named = process.argv[2];
  const result = checkImageDigests(resolve(import.meta.dir, "../src/harnesses/pentest/engine"), IMAGE_REGISTRY, named ? resolve(named) : undefined);
  (result.ok ? console.log : console.error)(result.message);
  process.exit(result.ok ? 0 : 1);
}
