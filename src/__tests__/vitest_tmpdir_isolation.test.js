// @vitest-environment node

import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

it("gives each test worker the temporary directory of its run", () => {
  expect(path.basename(os.tmpdir())).toMatch(/^meridian-vitest-/);
});
