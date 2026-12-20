// Release gate for the sandbox images. When OmniWarrant publishes them, `image-digests.json` must hold a digest for each
// one: a release without them still works, but every install would build the images instead of pulling them, and the
// "pull only by a recorded digest" protection would do nothing (docs/SANDBOX.md). Run it before tagging a release:
//
//   bun scripts/check-image-digests.ts
//
// With no registry in src/shared/identity.ts nothing is published, so there is nothing to check and it succeeds.
import { resolve } from "node:path";
import { missingDigests } from "../src/harnesses/pentest/images";
import { IMAGE_REGISTRY } from "../src/shared/identity";

export interface DigestCheck { ok: boolean; message: string }

/** Whether the digests recorded under `root` cover every sandbox image of these sources, for a build that publishes to `registry`. */
export function checkImageDigests(root: string, registry: string | undefined): DigestCheck {
  if (!registry) {
    return { ok: true, message: "No image registry is set (IMAGE_REGISTRY in src/shared/identity.ts): the images are built on each machine, so no digests are needed." };
  }
  const missing = missingDigests(root);
  if (missing.length) {
    return {
      ok: false,
      message: `image-digests.json has no digest for: ${missing.join(", ")}.\n`
        + "Take them from the \"Pentest sandbox images\" workflow run of the commit being released (its job summary and the image-digests artifact).",
    };
  }
  return { ok: true, message: "image-digests.json has a digest for every sandbox image." };
}

if (import.meta.main) {
  const result = checkImageDigests(resolve(import.meta.dir, "../src/harnesses/pentest/engine"), IMAGE_REGISTRY);
  (result.ok ? console.log : console.error)(result.message);
  process.exit(result.ok ? 0 : 1);
}
