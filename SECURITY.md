# Security policy

OmniWarrant is an offensive-security tool: a pentest sends real attack traffic to a real system. This policy covers two things: how the tool may be used, and how to report a flaw in the tool itself.

## Authorized use only

- Test only systems you own, or systems whose owner has given you permission for this kind of test (a contract, a written scope, or a bug bounty program that allows it).
- OmniWarrant makes you confirm that permission before a pentest is saved, asks again before every run starts or resumes, and asks again when the target or the scope changes. These checks protect you and the target's owner. Do not work around them, and do not send changes that remove or weaken them.
- Every request a pentest sends carries the header `X-OmniWarrant-Engagement: <engagement id>`. A system owner can use it to recognise the test and block it. Do not strip it.
- A pentest reaches only the hosts in its scope, at a limited request rate, and by default it makes no destructive change (the exceptions, throwaway benchmark challenges and local practice labs, are in `docs/PENTEST-SAFEGUARDS.md`).
- Testing a system you are not allowed to test is illegal in most places, whatever the tool does.
- Source scans only read code. The proof of concept a scan writes is text for you to run yourself, against a system you own or may test. OmniWarrant does not run it.

Each safeguard, the code that enforces it and the tests that cover it are listed in `docs/PENTEST-SAFEGUARDS.md`.

## Supported versions

OmniWarrant has not published a release yet. Until it does, only the latest commit of the main branch is supported. Once there are releases, only the latest release line receives security fixes: upgrade before you report.

## Reporting a vulnerability

Do not open a public issue, pull request or post for a security problem.

Report it privately:

- If your copy comes from a code host that offers private vulnerability reporting (on GitHub: the repository's Security tab, then Report a vulnerability), use that.
- Otherwise, contact the person or organization that gave you this copy of OmniWarrant and ask them to pass your report to the maintainers.

OmniWarrant has no server, no account and no mailbox of its own, so there is nowhere hosted to send a report.

Please include:

- what the flaw is and what an attacker gains from it;
- the OmniWarrant version or commit, your operating system and your Docker version;
- the shortest steps that reproduce it, against your own installation or a test target you own;
- logs or screenshots with secrets and other people's data removed.

Do not send real credentials, keys, tokens or data from systems that are not yours.

## What is in scope

- A way to start a pentest without the authorization confirmation or the consent screen, or to remove or change the traffic marker header.
- A way for a pentest to reach a host outside its scope, to reach an internal address through a name whose DNS answer changes, or to go past its request-rate limit.
- A way to make a run that is not allowed to be destructive damage its target, when the weakness is in OmniWarrant's own checks and not only in the model's behaviour.
- An escape from the sandbox: the agent container reaching the Docker socket, a host folder, or the network without going through the proxy.
- The local dashboard: another website or another local user reaching its API, path traversal when it serves files, and provider keys or test-account passwords showing up in an API response, a report or a log.
- The Assistant taking a risky action (editing or starting a pentest, changing settings) without the person approving it on its card.
- Something leaving the machine that the user did not set up, such as a telemetry-style call, an automatic update check or a hosted service.
- A release, installer or sandbox image that is accepted without being verified.

## What is out of scope

- Using OmniWarrant against systems you are not authorized to test.
- "OmniWarrant can be used to attack systems": that is what the tool is for, with permission.
- Weaknesses of a model, a model provider, Docker, a browser or another dependency that do not come from how OmniWarrant uses them. Report those to their own projects.
- A destructive command that the shell guard misses. The guard is a best-effort filter and not a guarantee (see `docs/PENTEST-SAFEGUARDS.md`). You are welcome to report it as a hardening idea.
- Denial of service against your own machine, self-XSS, and missing headers with no concrete impact.
- Social engineering of maintainers or users.

## What to expect

OmniWarrant is maintained on a best-effort basis. We aim to acknowledge a report within about a week and to keep you informed, but we cannot promise a fix date. If a report is accepted, we coordinate the fix with you, say which release contains it, and credit you if you wish. If it is declined, we explain why.

## Disclosure

Please keep the details private until a fix is available, or for 90 days after your report if no fix has appeared, whichever comes first, unless we agree on another date. If the flaw is already being exploited, we may disclose sooner.

## Safe harbor

We welcome good-faith research. If you follow this policy, test only your own installation and systems you own, and stop once you have shown the problem, we will not take legal action against you for it. This does not exempt you from the laws that apply to you.
