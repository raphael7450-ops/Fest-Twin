import fs from "node:fs";
import { describe, expect, it } from "vitest";

describe("VWorld deployment configuration", () => {
  it("uses the same SSH archive deployment for CI and manual releases", () => {
    const workflow = fs.readFileSync(".github/workflows/deploy.yml", "utf8");
    const manual = fs.readFileSync("scripts/remote-deploy.js", "utf8");
    const deploy = fs.readFileSync("scripts/deploy-forecast-archive.sh", "utf8");
    expect(workflow).toContain("npm run deploy:remote");
    expect(workflow).toContain("SSH_KNOWN_HOSTS");
    expect(workflow).not.toContain("git reset");
    expect(manual).toContain("StrictHostKeyChecking=yes");
    expect(manual).not.toContain("REMOTE_PASS");
    expect(manual).toContain("HEAD:scripts/deploy-forecast-archive.sh");
    for (const target of ["/app/forecast-archive", "/app/data/scenarios_db.json", "/run/secrets/forecast_archive_key,readonly"]) {
      expect(deploy).toContain("target=" + target);
    }
    expect(deploy).toContain("rollback");
  });

  it("does not retain map environment names in the Naver DataLab proxy", () => {
    const trendProxy = fs.readFileSync("server/trendProxy.js", "utf-8");
    const mapEnvironmentName = /\b(?:VITE|NAVER)_[A-Z_]*MAP[A-Z_]*\b/;

    expect(trendProxy).toContain("NAVER_DATALAB_CLIENT_ID");
    expect(trendProxy).toContain("NAVER_DATALAB_CLIENT_SECRET");
    expect(trendProxy).not.toMatch(mapEnvironmentName);
  });
});
