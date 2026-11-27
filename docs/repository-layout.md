# Repository layout and publishing workflow

Everything lives in one GitHub repository, [SDU_Portal_Backend](https://github.com/Ruslando123/SDU_Portal_Backend):

| Folder | Contents |
| --- | --- |
| `backend/` | Kotlin/Spring Boot service, Flyway migrations, tests |
| `frontend/` | Next.js Student Portal (an ordinary folder; earlier revisions pinned it as a submodule) |
| `infrastructure/` | Demo scripts, synthetic fixtures, monitoring, k6 and benchmark tooling |
| `docs/` | Shared design, API contracts and measured reports |

Compose/demo scripts, Gradle documentation checks and server-side report readers use these relative paths.

## Get the project on another computer

```sh
git clone https://github.com/Ruslando123/SDU_Portal_Backend.git SDU_Portal
cd SDU_Portal
```

Follow the [root setup guide](../README.md) or [Windows local testing guide](windows-local-quickstart.md). Cloning does not start paid cloud resources. Supply fresh local secrets using the documented scripts. Runtime `.env` files, private keys, session artifacts, database exports, generated binaries, dependency caches and raw local benchmark directories are ignored. Source scripts, Gradle wrapper and dependency lockfiles are tracked.

Cloud run artifacts remain operator-controlled local data, outside Git. Never commit session cookies or management credentials.

## Update and publish changes

```sh
git pull --ff-only
git switch -c feature/short-description
# edit, then run the backend tests and `npm run typecheck` in frontend/
git add <reviewed-files>
git commit -m "Describe the change"
git push -u origin feature/short-description
```

Commit or safely preserve local changes before updating. Do not use forced checkout/reset to discard another person's work.

## Release evidence

The initial publication includes the optional SQL projector and corrected drain-first recovery from [the measured experiment](memory-rabbitmq-projector-optimization.md). That experiment did not qualify 2,500 VUs. Historical migrations and benchmark reports are preserved; publication does not change measured results or start another benchmark.
