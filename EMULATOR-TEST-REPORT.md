# M-REP — Debug APK Emulator Smoke Test Report

Date: 2026-12-12 (UTC, ~04:45 PKT). Tester: subagent (smoke test, not a full QA pass).
Requested by Raghib: "ye test tm nhe kar sakty ho kissi phone py test karlo jesy tm"
("can't you test it — test it on some phone somehow").

## Verdict: ❌ NOT TESTED — the emulator cannot boot in this VM

**The APK was never installed, never launched, and no screenshot or logcat
exists, because there is no Android device to run it on in this VM.**
This is a blocker in the environment, not a failure of the APK itself.
Nothing here is a pass — and nothing is faked as one.

## 1. Why the emulator cannot boot (the evidence)

Host facts, all verified this session:

| Check | Result |
|---|---|
| `/dev/kvm` | Does not exist |
| CPU flags | No `vmx` / `svm` in `/proc/cpuinfo` — no hardware virtualization at all |
| CPUs / RAM | 4 vCPUs (1.5 shared-CPU millis cell limit), ~8 GB total, ~0.6 GB available at test time |
| Disk | Root fs (`/`) only 7.5 GB total / 6.1 GB free; `/home/hatch` 150 GB / 138 GB free |
| Emulator | Android Emulator 37.3.10.0 (build_id 16970787), freshly installed this session |

Two independent boot attempts, both fatal in seconds:

### Attempt A — x86_64 image, software emulation (`-no-accel`)

AVD `mrep_test`, system image `system-images;android-34;google_apis;x86_64`,
1024 MB RAM, headless (`-no-window -no-accel -no-audio -no-boot-anim
-memory 1024 -gpu swiftshader_indirect -wipe-data`).

```
ERROR | x86_64 emulation currently requires hardware acceleration!
CPU acceleration status: KVM requires a CPU that supports vmx or svm
```

Emulator 37.x has removed the TCG/software fallback for x86_64 guests:
`-no-accel` (and `-accel off`) is refused outright. `-accel tcg` is not
even a valid value any more (`valid values are: on off auto`).

### Attempt B — ARM64 image (the usual no-KVM fallback)

AVD `mrep_arm`, system image `system-images;android-34;aosp_atd;arm64-v8a`
(AOSP Test Device image, chosen as the smallest/fastest-booting ARM image),
1024 MB RAM, same headless flags.

```
FATAL | Avd's CPU Architecture 'arm64' is not supported by the QEMU2 emulator
        on x86_64 host. System image must match the host architecture.
```

So on this emulator build, on an x86_64 host without KVM: x86_64 guests
demand KVM, and ARM guests are refused entirely. There is no guest
architecture left that this emulator will run here.

## 2. What was done (setup that did succeed)

- **Proxy:** `localproxy.py` restarted on 127.0.0.1:8899 (reads the egress
  proxy credentials from the runtime env, never stored); sdkmanager worked
  through it with `JAVA_TOOL_OPTIONS=-Djava.net.preferIPv4Stack=true`.
- **Installed via sdkmanager (all exit 0):**
  - `emulator` 37.3.10
  - `system-images;android-34;google_apis;x86_64` (x86_64-34_r14, ~1.5 GB)
  - `system-images;android-34;aosp_atd;arm64-v8a` (arm64-v8a-34_r02, ~0.9 GB)
  - `platforms;android-34`
- **AVDs created:** `mrep_test` (x86_64, Pixel) and `mrep_arm` (ARM64 ATD,
  Pixel), both 1024 MB RAM, audio off, GPU `swiftshader_indirect`.
- **Disk-space failure fixed along the way:** the first boot attempt died
  with `FATAL | Not enough space to create userdata partition. Available:
  6176.52 MB ... need 7372.80 MB` because the AVD home defaulted to
  `/root/.android/avd` on the 7.5 GB root filesystem. The AVD home was moved
  to `~/workspace/m-rep/emulator-test/avd-home/avd/` (138 GB free) and the
  `.ini` path updated. The space problem is solved; the KVM problem is not.
- **APK confirmed present and untouched:** `app-debug.apk`, 159,152,376
  bytes, `com.example.mrep_mobile`, v1.0.0, minSdk 24, targetSdk 36.
  It was **not** rebuilt, per instructions.
- **Launcher activity confirmed from the manifest:** `.MainActivity`
  (would have been launched as
  `com.example.mrep_mobile/.MainActivity`).
- **Demo login confirmed from README:** `mr.ali` / `Mr@123` (demo mode,
  no backend needed) — never reached, no device.

## 3. What was NOT done

- No emulator booted (`adb devices` stayed empty in every attempt).
- No `adb install`, no app launch, no screenshot, no logcat, no login
  attempt. There are no screenshots in `emulator-test/` because there was
  never a running device to capture.
- No backend started; per instructions PostgreSQL was not reinstalled.
  (Observation, not used: `postgres 16/main` processes are in fact running
  in this VM now — the brief said PostgreSQL was gone after a VM
  replacement, so something/someone has restored it since. Not verified
  whether the `mrep_dev` database or seed data exists.)

## 4. What would unblock a real test

1. **Best: a real Android phone.** `adb install -r
   mobile/build/app/outputs/flutter-apk/app-debug.apk`, then launch and
   log in with `mr.ali` / `Mr@123` in demo mode. This is what Raghib asked
   for ("kissi phone py test karlo") and it is the only path that tests
   real GPS, Play Integrity, keystore and background tracking anyway.
2. **A VM/host with KVM (VT-x/AMD-V exposed):** the x86_64 AVD
   `mrep_test` would then boot normally; everything needed is already
   installed.
3. **Not recommended: an older emulator build with TCG support.**
   Emulator 37.x removed software x86_64 emulation; an old (pre-36)
   emulator zip downloaded directly from Google might still run it under
   TCG, but on 1.5 shared CPUs a full Android 14 boot would take far
   longer than the 30-minute sane limit, and interaction would be nearly
   unusable. Not attempted.

## 5. Files left behind

- This report: `~/workspace/m-rep/EMULATOR-TEST-REPORT.md`
- `~/workspace/m-rep/emulator-test/emulator-boot.log` — attempt A log
  (space failure, then KVM failure after the move)
- `~/workspace/m-rep/emulator-test/emulator-boot-arm.log` — attempt B log
  (ARM architecture refusal)
- `~/workspace/m-rep/emulator-test/avd-home/avd/` — AVDs `mrep_test`
  (x86_64) and `mrep_arm` (ARM64 ATD), ready to boot on a KVM-capable host
- SDK additions (reusable): `android-sdk/emulator`,
  `android-sdk/system-images/android-34/{google_apis/x86_64,
  aosp_atd/arm64-v8a}`, `android-sdk/platforms/android-34`
- Clean state: no emulator/qemu/adb/localproxy processes left running;
  ports free. Nothing published or deployed anywhere.
