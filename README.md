# MediConnect: website and apps

One healthcare platform, four ways in: website, Windows, Android and iPhone. Patients book visits, read their records and talk to their care team; doctors, clinic staff and administrators work in the same system, in separate US and EU regions.

**[Website](https://mediconnect.zahidul-islam.com)** · **[Download the apps](https://github.com/Zahidulislam2222/mediconnect-hub/releases/latest)** · **[All documents](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/README.md)** · **[What is live](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/RELEASE-STATUS.md)**

Built and maintained by [Zahidul Islam](https://github.com/Zahidulislam2222).

## The four apps

| App | Get it | Good to know |
|---|---|---|
| Website | [mediconnect.zahidul-islam.com](https://mediconnect.zahidul-islam.com) | Public pages, without sign-in |
| Windows 10 and 11 | [Latest release](https://github.com/Zahidulislam2222/mediconnect-hub/releases/latest), `…-setup.exe` | No paid signing certificate, so Windows warns before it starts |
| Android 8 and newer | [Latest release](https://github.com/Zahidulislam2222/mediconnect-hub/releases/latest), one `.apk` per region (US, EU) | Installed by hand, not from the Play Store |
| iPhone | [Latest release](https://github.com/Zahidulislam2222/mediconnect-hub/releases/latest), one simulator package per region | Runs in Apple's simulator on a Mac; a real iPhone needs a paid Apple membership |

Accounts are by invitation and hold synthetic test data. Payments run in test mode and no patients are treated: do not enter real health or payment data. `SHA256SUMS.txt` in each release lists the checksums.

## What is inside

| Role | Main functions |
|---|---|
| Patient | Booking, visits, video, chat, records, pharmacy, bills and plans, symptom checker, export and erasure request |
| Doctor | Queue, patient records with permission, prescriptions, clinical tools, chat, video, figures |
| Staff | Shifts, tasks, announcements, directory |
| Administrator | People, account closures, audit records, health of the services |

The [app overview](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/APPS.md) shows which function each app has.

| Property | How |
|---|---|
| Safe sign-in | Second factor for every account, tokens handled by the sign-in library |
| Two regions | Every request goes to the region of the account |
| Live chat | A message is on the other screen after about a second; nothing is lost when the connection breaks |
| Usable by everybody | Keyboard and automatic WCAG 2.2 AA checks on public and signed-in pages |
| Assistant | Says that it is software, uses approved texts, shows the emergency number |

## Start as a developer

Node.js 22. Copy `.env.example` to an ignored local file and fill in the public settings. Everything that starts with `VITE_` is visible to visitors: never put a secret there.

```bash
npm ci
npm run dev
npm run typecheck
npm run lint
npm run verify:config
npm run test:e2e
npm run build
```

The unit tests (`npm test`) read public settings from the environment. `node native/windows/tests/test-settings.mjs <new file>` writes a complete set of made-up values; export its `VITE_` names first.

| Folder | Content |
|---|---|
| `src/` | Website: pages, components, texts in `src/content/`, settings in `src/config/env.ts` |
| `native/windows`, `native/android`, `native/ios` | The apps; shared rules in `native/shared` ([overview](native/README.md)) |
| `deploy/shared-vps` | [Public website](deploy/shared-vps/README.md) |
| `deploy/connected` | [Signed-in application](deploy/connected/README.md) |
| `e2e/` | Browser tests |
| `android/` | The first Android version (Capacitor), kept until the new app is accepted |

Requests go through `src/lib/api.ts`, profile data through `src/lib/secure-storage.ts`. A hidden page or button never replaces the check on the server.

## Documents of the platform

[Architecture](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/ARCHITECTURE.md) · [Security](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/SECURITY-ARCHITECTURE.md) · [Privacy](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/PRIVACY-AND-DATA.md) · [Law US and EU](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/COMPLIANCE-AND-LAW.md) · [Plan for 1,000,000+ simultaneous users](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/SCALABILITY.md) · [Availability targets](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/RELIABILITY.md) · [Accessibility](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/ACCESSIBILITY.md) · [AI rules](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/AI-GOVERNANCE.md) · [Changes](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/CHANGELOG.md) · [Roadmap](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/ROADMAP.md)

## Contact and licence

Support: **muhammadzahidulislam2222@gmail.com**, please without health records, passwords or payment data. [Report a weakness](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [MIT licence](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.md)
