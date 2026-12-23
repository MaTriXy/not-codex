import { describe, expect, it } from "vite-plus/test";

import { cloneUrlForProtocol, cloneUrlProtocol, withoutRemoteUrlCredentials } from "./cloneUrl.ts";

describe("withoutRemoteUrlCredentials", () => {
  it.each([
    ["https://user:pa@ss@git.example.com/repo.git?token=1", "https://git.example.com/repo.git"],
    ["ssh://git@git.example.com/repo.git", "ssh://git@git.example.com/repo.git"],
    ["ssh://git:pa@ss@git.example.com:2222/repo.git", "ssh://git@git.example.com:2222/repo.git"],
    ["git+ssh://git:secret@git.example.com/repo.git", "git+ssh://git@git.example.com/repo.git"],
    ["ssh+git://git:secret@git.example.com/repo.git", "ssh+git://git@git.example.com/repo.git"],
    ["notssh://token@git.example.com/repo.git", "notssh://git.example.com/repo.git"],
    ["sshx://token@git.example.com/repo.git", "sshx://git.example.com/repo.git"],
    ["ftp://user:secret@git.example.com/repo.git", "ftp://git.example.com/repo.git"],
    ["ftps://user:secret@git.example.com/repo.git", "ftps://git.example.com/repo.git"],
    ["git://git.example.com/repo.git", "git://git.example.com/repo.git"],
    ["ftp://git.example.com/repo.git?token=1", "ftp://git.example.com/repo.git"],
    [
      "ssh://git:secret@git.example.com/repo.git?token=1",
      "ssh://git@git.example.com/repo.git?token=1",
    ],
    ["ftp://user:pa#ss@git.example.com/repo.git", "ftp://git.example.com/repo.git"],
    ["ftp://user:pa?ss@git.example.com/repo.git", "ftp://git.example.com/repo.git"],
    ["https://user:pa#ss@git.example.com/repo.git", "https://git.example.com/repo.git"],
    ["ssh://git:pa#ss@git.example.com/repo.git", "ssh://git@git.example.com/repo.git"],
    ["ssh://git:pa?ss@git.example.com/repo.git", "ssh://git@git.example.com/repo.git"],
    ["ssh://git@git.example.com/repo.git?x=1", "ssh://git@git.example.com/repo.git?x=1"],
    ["  https://user:secret@git.example.com/repo.git", "https://git.example.com/repo.git"],
    ["git@git.example.com:team/repo.git", "git@git.example.com:team/repo.git"],
    [
      "helper::https://user:secret@git.example.com/repo.git",
      "helper::https://git.example.com/repo.git",
    ],
    [
      "helper::ftp://user:secret@git.example.com/repo.git",
      "helper::ftp://git.example.com/repo.git",
    ],
  ])("cleans %s", (remote, expected) => {
    expect(withoutRemoteUrlCredentials(remote)).toBe(expected);
  });
});

describe("cloneUrlForProtocol", () => {
  it("refuses rewrites that would guess wrong", () => {
    for (const url of [
      "https://host.example/team/repo.git#readme",
      "https://host.example/team/repo.git?view=code",
      "https://host.example?ref=/team/repo.git",
      "https://host.example#ref/team/repo.git",
    ]) {
      expect(cloneUrlForProtocol(url, "ssh")).toBeNull();
      expect(cloneUrlForProtocol(url, "https")).toBe(url);
    }
    expect(cloneUrlForProtocol("https://host.example/team/repo%ZZ.git", "ssh")).toBeNull();
    expect(cloneUrlForProtocol("ssh://git@host.example:2222/a/b.git", "https")).toBeNull();
    expect(cloneUrlForProtocol("https://host.example:8443/a/b.git", "ssh")).toBeNull();
    expect(cloneUrlForProtocol("https://host.example:8443/a/b.git", "https")).toBe(
      "https://host.example:8443/a/b.git",
    );
    expect(cloneUrlForProtocol("ssh://git@[2001:db8::1]:2222/a/b.git", "https")).toBeNull();
    expect(cloneUrlForProtocol("ssh://git@[2001:db8::1]:2222/a/b.git", "ssh")).toBe(
      "ssh://git@[2001:db8::1]:2222/a/b.git",
    );
    expect(cloneUrlForProtocol("https://[2001:db8::1]:8443/a/b.git", "ssh")).toBeNull();
    expect(cloneUrlForProtocol("https://[2001:db8::1]:8443/a/b.git", "https")).toBe(
      "https://[2001:db8::1]:8443/a/b.git",
    );
    expect(cloneUrlForProtocol("git@host.example:/srv/repo.git", "https")).toBeNull();
    expect(cloneUrlForProtocol("git@[2001:db8::1]:/srv/repo.git", "https")).toBeNull();
    expect(cloneUrlForProtocol("[2001:db8::1]:/srv/repo.git", "https")).toBeNull();
    expect(cloneUrlForProtocol("/srv/git/repo.git", "https")).toBeNull();
    expect(cloneUrlProtocol("file:///srv/git/repo.git")).toBeNull();
  });

  it.each([
    "git@ssh.dev.azure.com:v3/Fabrikam/Project1/fab_repo",
    "git@ssh.dev.azure.com:v3/Fabrikam/Project1/fab_repo/",
  ])("uses Azure's HTTPS host and repository path for %s", (url) => {
    expect(cloneUrlForProtocol(url, "https")).toBe(
      "https://dev.azure.com/Fabrikam/Project1/_git/fab_repo",
    );
  });

  it.each([
    [
      "https://dev.azure.com/Fabrikam/Project1/_git/fab_repo",
      "git@ssh.dev.azure.com:v3/Fabrikam/Project1/fab_repo",
    ],
    [
      "https://dev.azure.com/Fabrikam/Project1/_git/fab_repo/",
      "git@ssh.dev.azure.com:v3/Fabrikam/Project1/fab_repo",
    ],
    [
      "https://Fabrikam@dev.azure.com/Fabrikam/Project1/_git/fab_repo",
      "git@ssh.dev.azure.com:v3/Fabrikam/Project1/fab_repo",
    ],
    [
      "https://dev.azure.com/Fabrikam/_git/MyProject",
      "git@ssh.dev.azure.com:v3/Fabrikam/MyProject/MyProject",
    ],
  ])("uses Azure's SSH host and repository path for %s", (url, expected) => {
    expect(cloneUrlForProtocol(url, "ssh")).toBe(expected);
  });

  it("switches legacy visualstudio.com remotes between Azure's SSH and HTTPS forms", () => {
    expect(
      cloneUrlForProtocol("https://Fabrikam.visualstudio.com/Project1/_git/fab_repo", "ssh"),
    ).toBe("Fabrikam@vs-ssh.visualstudio.com:v3/Fabrikam/Project1/fab_repo");
    expect(
      cloneUrlForProtocol(
        "https://Fabrikam.visualstudio.com/DefaultCollection/Project1/_git/fab_repo",
        "ssh",
      ),
    ).toBe("Fabrikam@vs-ssh.visualstudio.com:v3/Fabrikam/Project1/fab_repo");
    expect(
      cloneUrlForProtocol(
        "https://Fabrikam.visualstudio.com/DefaultCollection/_git/MyProject",
        "ssh",
      ),
    ).toBe("Fabrikam@vs-ssh.visualstudio.com:v3/Fabrikam/MyProject/MyProject");
    expect(cloneUrlForProtocol("https://Fabrikam.visualstudio.com/_git/MyProject", "ssh")).toBe(
      "Fabrikam@vs-ssh.visualstudio.com:v3/Fabrikam/MyProject/MyProject",
    );
    expect(
      cloneUrlForProtocol(
        "Fabrikam@vs-ssh.visualstudio.com:v3/Fabrikam/Project1/fab_repo",
        "https",
      ),
    ).toBe("https://Fabrikam.visualstudio.com/Project1/_git/fab_repo");
  });

  it("switches Bitbucket Cloud between its SSH and HTTPS hosts", () => {
    expect(cloneUrlForProtocol("https://bitbucket.org/workspace/repo.git", "ssh")).toBe(
      "git@ssh.bitbucket.org:workspace/repo.git",
    );
    expect(cloneUrlForProtocol("git@ssh.bitbucket.org:workspace/repo.git", "https")).toBe(
      "https://bitbucket.org/workspace/repo.git",
    );
  });

  it("switches between scp-style SSH and HTTPS", () => {
    expect(cloneUrlForProtocol("git@github.com:example/project.git", "https")).toBe(
      "https://github.com/example/project.git",
    );
    expect(cloneUrlForProtocol("https://github.com/example/project.git", "ssh")).toBe(
      "git@github.com:example/project.git",
    );
    expect(cloneUrlForProtocol("ssh://git@gitlab.com/group/sub/repo.git", "https")).toBe(
      "https://gitlab.com/group/sub/repo.git",
    );
    expect(cloneUrlForProtocol("git@[2001:db8::1]:org/repo.git", "https")).toBe(
      "https://[2001:db8::1]/org/repo.git",
    );
    expect(cloneUrlForProtocol("[2001:db8::1]:org/repo.git", "https")).toBe(
      "https://[2001:db8::1]/org/repo.git",
    );
    expect(cloneUrlForProtocol("ssh://git@[2001:db8::1]/org/repo.git", "https")).toBe(
      "https://[2001:db8::1]/org/repo.git",
    );
    expect(cloneUrlForProtocol("https://[2001:db8::1]/org/repo.git", "ssh")).toBe(
      "git@[2001:db8::1]:org/repo.git",
    );
    for (const [literal, encoded] of [
      ["my repo.git", "my%20repo.git"],
      ["repo%20name.git", "repo%2520name.git"],
      ["repo#1?.git", "repo%231%3F.git"],
    ]) {
      const scp = `git@host.example:team/${literal}`;
      const https = `https://host.example/team/${encoded}`;
      expect(cloneUrlForProtocol(https, "ssh")).toBe(scp);
      expect(cloneUrlForProtocol(scp, "https")).toBe(https);
      expect(cloneUrlForProtocol(`ssh://git@host.example/team/${encoded}`, "https")).toBe(https);
    }
    expect(cloneUrlForProtocol("ssh://git@host.example/team/repo%20name#1?.git", "https")).toBe(
      "https://host.example/team/repo%20name%231%3F.git",
    );
    expect(cloneUrlForProtocol("ssh://git@host.example/team/my spec#100%.git", "https")).toBe(
      "https://host.example/team/my%20spec%23100%25.git",
    );
  });

  it("keeps the URL as is for its own protocol and drops HTTPS credentials on switch", () => {
    expect(cloneUrlForProtocol("https://token@github.com/a/b.git", "https")).toBe(
      "https://token@github.com/a/b.git",
    );
    expect(cloneUrlForProtocol("https://token@github.com/a/b.git", "ssh")).toBe(
      "git@github.com:a/b.git",
    );
  });
});

describe("SSH-only hosts", () => {
  it.each([
    ["git@SSH.github.com:org/project.git", "https://github.com/org/project.git"],
    ["ssh://git@ssh.github.com:443/org/project.git", "https://github.com/org/project.git"],
    ["git@altssh.gitlab.com:group/sub/repo.git", "https://gitlab.com/group/sub/repo.git"],
    ["ssh://git@ALtSsh.gitlab.com:443/sub/repo.git", "https://gitlab.com/sub/repo.git"],
    ["ssh.github.com.example:org/project.git", "https://ssh.github.com.example/org/project.git"],
    ["ssh://git@ssh.github.com:2222/project.git", null],
    ["ssh://git@custom.example:443/org/project.git", null],
    ["git@custom.example:/absolute/project.git", null],
    ["helper::https://host/repo", null],
    ["C:/local/folder", null],
  ])("converts %s only for a known transport", (input, expected) => {
    expect(cloneUrlForProtocol(input, "https")).toBe(expected);
  });
  it.each([
    "https://host/org/repo?token=abc",
    "https://host/org/repo#branch",
    "https://host/%00repo",
    "https://host:8443/org/repo",
    "https://host/org/bad%",
  ])("keeps ambiguous HTTPS addresses unchanged (%s)", (url) => {
    expect(cloneUrlForProtocol(url, "ssh")).toBeNull();
  });
});
