# Security policy

## Supported versions

Only the latest release receives fixes.

## Reporting a vulnerability

Open a private security advisory on GitHub
(Security -> Advisories -> Report a vulnerability) or email thf85@qq.com.
Please do not open a public issue for a vulnerability.

## Threat model

merge-on-commit runs as a git hook inside the repository it is installed in,
with the privileges of whoever runs `git commit`. Keep that in mind:

- it executes the `git` binary and the Node interpreter recorded at install time;
- the hook shim embeds absolute paths, so a repository copied to another machine
  needs `moc init` again;
- it never contacts the network and never runs repository-supplied code.
