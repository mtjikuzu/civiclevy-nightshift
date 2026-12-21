import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("deployment artifacts", () => {
  it("ships a system systemd unit with the required user, environment and PATH", async () => {
    const unit = await readFile(
      join(process.cwd(), "deploy", "civiclevy-nightshift.service"),
      "utf8"
    );
    expect(unit).toContain("User=night");
    expect(unit).toContain("Group=night");
    expect(unit).toContain("Environment=HOME=/home/night");
    expect(unit).toContain(
      "Environment=PATH=/home/night/.local/bin:/usr/local/go/bin:/home/night/go/bin:/usr/local/bin:/usr/bin:/bin"
    );
    expect(unit).toContain("EnvironmentFile=/home/night/.config/nightwatch/deepseek.env");
    expect(unit).toContain("EnvironmentFile=-/home/night/.config/nightwatch/commandcode.env");
    expect(unit).toContain("EnvironmentFile=-/home/night/.config/nightwatch/sonarqube.env");
    expect(unit).toContain("WorkingDirectory=/home/night/work/civiclevy-nightshift");
    expect(unit).toContain("ExecStart=/usr/bin/npm start");
    expect(unit).toContain("KillMode=control-group");
    expect(unit).toContain("Restart=on-failure");
    expect(unit).toContain("WantedBy=multi-user.target");
    expect(unit).not.toContain("WantedBy=default.target");
  });

  it("documents the system unit install and tool PATH in the README", async () => {
    const readme = await readFile(join(process.cwd(), "README.md"), "utf8");
    expect(readme).toContain("system systemd unit");
    expect(readme).toContain("/etc/systemd/system/");
    expect(readme).toContain("sudo systemctl enable --now civiclevy-nightshift.service");
    expect(readme).toContain("User=night");
    expect(readme).toContain("/home/night/.local/bin");
    expect(readme).toContain("/usr/local/go/bin");
    expect(readme).toContain("ExecStart=/usr/bin/npm start");
  });
});
