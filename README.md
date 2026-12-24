# MediConnect Hub

React/TypeScript website with Windows, Android and iOS clients for MediConnect's patient, clinician, staff and administrator journeys.

**Website:** [mediconnect.zahidul-islam.com](https://mediconnect.zahidul-islam.com) · **Maintainer:** Zahidul Islam · **Support:** muhammadzahidulislam2222@gmail.com

## Current delivery — 2026-12-24

Demonstration with synthetic data; it serves no patients. The public website shows the platform and its articles and has no sign-in by design. The signed-in application is complete, tested with synthetic accounts for all four roles in both regions, and not a public site.

| Area | State |
|---|---|
| Public website | Deployed; every release compares the served files with the reviewed build |
| Signed-in web application | Patient, clinician, staff and administrator journeys, checked against the live services on 2026-12-24 |
| Windows app (`native/windows`) | The signed-in application in a window of its own; installer without a signing certificate |
| Android (Kotlin/Compose) and iOS (Swift/SwiftUI) | Built and tested on emulator and simulator; downloads on the release page, no store release and no check on real devices |
| Capacitor Android | Earlier implementation, kept until the replacement is accepted |

See the [release ledger](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/RELEASE-STATUS.md) for the exact scope and open phases.

## The four apps

| App | Get it | Good to know |
|---|---|---|
| Website | [mediconnect.zahidul-islam.com](https://mediconnect.zahidul-islam.com) | Public pages, without sign-in |
| Windows 10 and 11 | [Latest release](https://github.com/Zahidulislam2222/mediconnect-hub/releases/latest), `…-setup.exe` | Not signed with a paid certificate, so Windows warns before it starts |
| Android 8 and newer | [Latest release](https://github.com/Zahidulislam2222/mediconnect-hub/releases/latest), one `.apk` per region (US, EU) | Installed by hand, not from the Play Store |
| iPhone | [Latest release](https://github.com/Zahidulislam2222/mediconnect-hub/releases/latest), one simulator package per region | Runs in Apple's simulator on a Mac. Apple allows an installation on a real iPhone only with a paid developer membership |

Accounts are by invitation: nobody can register, and the sign-in pages say so. Everything is a demonstration with synthetic data; do not enter real health data. `SHA256SUMS.txt` in each release lists the checksums. How the packages are made: [Windows](native/windows/README.md), [Android](native/android/README.md), [iPhone](native/README.md).

## Local development

Use the package lockfile and supported Node toolchain. Copy `.env.example` to an ignored local environment file and populate approved public settings. Client variables are visible to users; never place server secrets in them.

```bash
npm ci
npm run dev
npm test
npm run typecheck
npm run lint
npm run verify:config
npm run test:e2e
npm run build
```

`typecheck` explicitly checks app, tooling, browser-test and connected-release projects. For the public deployment build, use `npm run build:public`; see [public release packaging](deploy/shared-vps/README.md). The connected build has its own [configuration and activation contract](deploy/connected/README.md).

Backend calls use `src/lib/api.ts`, SDK sessions use the maintained identity boundary, and profile data uses `src/lib/secure-storage.ts`. Preserve role/ownership/region checks and typed configuration. See [native clients](native/README.md) for retained mobile tooling and limitations.

## Platform documentation

- [Architecture](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/ARCHITECTURE.md), [setup/configuration](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/GETTING-STARTED.md), [API contracts](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/API-CONTRACTS.md)
- [Security](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/SECURITY-ARCHITECTURE.md), [privacy](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/PRIVACY-AND-DATA.md), [US/EU law](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/COMPLIANCE-AND-LAW.md), [AI governance](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/AI-GOVERNANCE.md)
- [Future 1M+ simultaneous-user scale](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/SCALABILITY.md), [uptime objectives and recovery](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/RELIABILITY.md), [operations](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/OPERATIONS.md)
- [Accessibility](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/ACCESSIBILITY.md), [roadmap](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/ROADMAP.md), [documentation index](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/README.md)

Capacity and uptime figures are future acceptance objectives; publish achieved values only with measured evidence. Regulated service activation requires the applicable operator, agreements and clinical/privacy approvals.

## Contributing and license

[Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Private vulnerability reporting](SECURITY.md) · [MIT license](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.md)
