import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const host = process.env.REMOTE_HOST || "192.168.55.223";
if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host)) throw new Error("Invalid REMOTE_HOST");
const target = "cwuser@" + host;
const flags = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=10"];
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
const ssh = command => execFileSync("ssh", [...flags, target, command], { encoding: "utf8" }).trim();
const revision = git("rev-parse", "--short=12", "HEAD").trim();
const image = ssh("docker inspect fest-twin-demo --format '{{.Config.Image}}'");
if (!/^fest-twin-demo:[a-zA-Z0-9_.-]+$/.test(image)) throw new Error("Unexpected deployment image");
if (image === "fest-twin-demo:archive-" + revision) {
  console.log("Already deployed:", revision);
} else {
  const dir = mkdtempSync(join(tmpdir(), "fest-twin-"));
  const archive = "fest-twin-" + revision + ".tar.gz";
  try {
    git("archive", "--format=tar.gz", "-o", join(dir, archive), "HEAD",
      "Dockerfile", ".dockerignore", "package.json", "package-lock.json", "src", "public",
      "server", "data", "index.html", "tsconfig.json", "tsconfig.node.json", "vite.config.ts");
    execFileSync("scp", [...flags, archive, target + ":" + archive], { cwd: dir, stdio: "inherit" });
    const script = git("show", "HEAD:scripts/deploy-forecast-archive.sh");
    execFileSync("ssh", [...flags, target, "sh -s -- " + revision + " " + image],
      { input: script, stdio: ["pipe", "inherit", "inherit"] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
