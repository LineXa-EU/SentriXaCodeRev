# CodeRev checks

Each topic goes into a reviewer's prompt when its signals match the files of the group.

## Secrets
Signals: always
- Keys, tokens or passwords in the code, in defaults, or in examples that people copy.
- Secrets shown in logs, error messages, process arguments, or files others can read.
- Predictable random values used as a secret.

## Shell and root scripts
Signals: ^#!.*\b(ba|z|da|k)?sh\b|\.sh$|\bsudo\b
- Unquoted or `eval`ed values, and values that start with `-` read as options.
- Fixed names in `/tmp`, links that are followed, and a gap between a check and its use.
- Programs found through a `PATH`, or files sourced from a place, that a normal user controls.
- Failures that continue: no `set -e`, ignored exit codes, a pipe that hides an error.
- Files and folders created by root that others can write.

## Downloads, updates and signing
Signals: \b(curl|wget|openssl|gpg|cosign|sha256sum)\b|SHA256SUMS|release-key|\bupdate\b
- Is everything downloaded checked before it is used, on every path, first install included?
- Does the key come from the same place as the file it checks? Who can replace both?
- Does the signature cover the version and every file? Can an old, valid release be served again?
- Does a missing tool, an empty file or a failed download skip the check?
- Is the checked file the exact file that is used afterwards?

## Docker
Signals: \bdocker\b|Dockerfile|compose\.ya?ml|^services:
- The Docker socket in a container, `privileged`, host network or PID, added capabilities.
- Ports open on every address that should be local only.
- Images by a movable tag where a digest is expected. Containers running as root for no reason.
- Host folders mounted writable. Secrets in image layers or in the environment.

## Web and API
Signals: \b(express|fastify|next|flask|django|laravel|axum|http\.createServer)\b|\b(req|request)\.(body|query|params|headers)\b
- A route without the login or ownership check of its peers.
- One customer reading or changing another's data by changing an id.
- User input in SQL, commands, file paths, HTML, redirects or server-side requests.
- Sessions and tokens still accepted after logout, password change or deletion.
- No limit on login attempts or on costly requests.

## Webhooks and payments
Signals: webhook|stripe|paypal
- A webhook accepted without a checked signature, or accepted twice.
- Price, plan or quantity taken from the client.

## CI and release
Signals: \.github/workflows/|\.gitlab-ci\.yml|\b(git push|npm publish|docker push)\b
- Code from an outside contribution running with secrets.
- Unpinned third-party actions. Tokens with more rights than needed.
- A release made from code that nobody checked.

## AI features
Signals: \b(openai|anthropic|langchain|llm)\b
- Outside text that can make the model use a tool or reveal another user's data.
- Model output used as HTML, SQL or a command.
