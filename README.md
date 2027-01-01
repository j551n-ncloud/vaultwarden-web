# Web vault for Vaultwarden with a Secrets Manager

This repository is an unofficial fork of [vw_web_builds](https://github.com/vaultwarden/vw_web_builds).
vw_web_builds is the web vault of Vaultwarden. It is a changed version of the Bitwarden web client.
This fork adds the pages of the Secrets Manager for the server in [vaultwarden-sm](https://github.com/j551n-ncloud/vaultwarden-sm).

WARNING: This is a hobby project and a proof of concept.
No independent expert has examined the security of the code.
Do not use it for real passwords or real secrets.

This project is not associated with Vaultwarden, Bitwarden or Bitwarden, Inc.
One person maintains it. It is not from the Vaultwarden team or the Bitwarden team.

## Questions and problems

Do not send questions or problems about this fork to Vaultwarden or Bitwarden.
Do not use their issue trackers, forums or chats for this fork.

| Topic | Where |
|---|---|
| A question or an error | [Issues of vaultwarden-sm-tools](https://github.com/j551n-ncloud/vaultwarden-sm-tools/issues) |
| A security problem | [SECURITY.md](SECURITY.md) |

Other documents in this repository, for example `CONTRIBUTING.md`, come from the Bitwarden web client.
They do not describe this fork.

## What the fork adds

| Part                                                                       | Location                                                |
| -------------------------------------------------------------------------- | ------------------------------------------------------- |
| Pages for projects, secrets, machine accounts, the trash and the event log | `apps/web/src/app/secrets-manager`                      |
| Sync between connected secrets and vault entries                           | `apps/web/src/app/secrets-manager/sync`                 |
| Texts in English and German                                                | `apps/web/src/locales/en` and `apps/web/src/locales/de` |

The branch `secrets-manager` contains the changes. Its base is the version v2026.11.5 of vw_web_builds.

## Build and test

Use the guide in the repository of the tools:
[vaultwarden-sm-tools, release](https://github.com/j551n-ncloud/vaultwarden-sm-tools/blob/main/release/README.md).
That guide builds one Docker image with the server and this web vault.

To build only the web vault, do these steps:

1. Install Node.js. The file `.nvmrc` tells you the version.
2. Run `npm ci` in the root folder.
3. Run `npm run dist:oss:selfhost` in the folder `apps/web`.

The result is in the folder `apps/web/build`.

To run the unit tests of the Secrets Manager pages, run this command in the root folder:

```sh
npx jest -c apps/web/jest.config.js app/secrets-manager
```

## License

The license of the code is the GPL-3.0. See [LICENSE.txt](LICENSE.txt).
The web vault is the open source client of Bitwarden, with changes.
The Secrets Manager pages are the code of this fork.
Nothing comes from the commercially licensed modules of Bitwarden.
This repository does not contain the folder `bitwarden_license` of the Bitwarden client.
The file `LICENSE.txt` comes from Bitwarden and still names that folder.

Bitwarden is a trademark of Bitwarden, Inc.
