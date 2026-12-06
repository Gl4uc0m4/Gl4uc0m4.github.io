---
title: "Using PX4 ULog Telemetry to Investigate Cyber-Physical Anomalies in Drones"
description: "PX4 ULog files record the cyber-physical feedback loop of a drone. This guide shows how to parse them with pyulog, run consistency checks on IMU, GNSS and power data, and turn anomalies into investigation leads rather than verdicts."
pubDate: "2026-12-02"
heroImage: '/px4-ulog-telemetry-security.png'
authors:
  - Miqang
categories:
  - Drone Security
  - Embedded Security
tags:
  - forensics
  - embedded
---

## The Fundamental Question

> If an attacker never modifies the autopilot binary, where might evidence of tampering still appear?

For many defenders, drone security still begins and ends with firmware integrity, encrypted links, and access control. Those controls matter, but they do not answer a complementary operational question: **is the vehicle behaving according to the physical world it claims to observe?**

Modern unmanned aircraft generate high-resolution telemetry from sensors, estimators, actuators, power systems, and communication links. PX4 records much of this data in ULog files. Those logs are not merely debugging artifacts; they are a structured record of the cyber-physical feedback loop that keeps a drone airborne.

Useful evidence is often not a suspicious binary or a modified parameter. It is an inconsistency: an IMU reading that cannot be explained by the vehicle’s motion, a GNSS position that changes faster than physics allows, a battery voltage that disagrees with observed power consumption, or an actuator response that does not match the commanded control output.

> **Scope of this guide.** The checks below are heuristics for triage. They can point an analyst to a time window worth investigating, but on their own they cannot prove an attack. The code snippets are starting points built on the documented ULog and uORB schemas; calibrate and test them on your own vehicle’s logs before relying on them. This article does not include a log of a real attack.

---

## 1. Drone Telemetry: Beyond Flight Performance

Telemetry analysis is commonly treated as a performance-engineering task: tune PID gains, inspect vibration, diagnose GPS problems, or investigate a crash. From a security perspective, the same data supports a different question:

**Does the observed telemetry remain physically and logically consistent?**

PX4 uses ULog to record uORB messages from sources including device inputs (sensors, RC input), internal states (CPU load, attitude, EKF state), and string messages such as `PX4_INFO()` and `PX4_ERR()` output. [1]

### Typical Telemetry Chain

1. A physical event occurs: vibration, wind gust, RF interference, power fluctuation, or sensor fault.
2. Sensors produce measurements: IMU, GNSS, barometer, magnetometer, battery monitor, and other peripherals.
3. PX4 publishes data through uORB.
4. The estimator fuses measurements into attitude, position, and velocity estimates.
5. The control pipeline generates actuator commands.
6. The logger writes selected topics into a ULog file.

> **Key Insight:** Malicious or faulty telemetry does not stand out because it is unusual; it stands out because it is inconsistent with the rest of the system.

---

## 2. PX4 ULog Internals Refresher

ULog is PX4’s self-describing binary logging format. A ULog file contains a fixed header, a definitions section, and a data section. [1]

```text
----------------------
|       Header       |
----------------------
|    Definitions     |
----------------------
|        Data        |
----------------------
```

The 16-byte header contains a seven-byte magic sequence, a one-byte format version, and an eight-byte timestamp (microseconds) marking when logging started. [1]

```text
| 0x55 0x4c 0x6f 0x67 0x01 0x12 0x35 | 0x01 | uint64_t       |
| File magic (7B)                     | Ver  | Timestamp (8B) |
```

After the header, each message in the definitions and data sections is preceded by a compact header: [1]

```c
struct message_header_s {
    uint16_t msg_size;
    uint8_t msg_type;
};
```

The **definitions section** carries basic information such as software version, message formats, and initial parameter values. The **data section** carries subscriptions, timestamped binary records, logged strings, synchronization markers, and dropout events. [1]

Important message types include (a subset; see the specification for the full list):

| Type | Purpose |
|---|---|
| `B` | Flag bits; tells a parser whether the log is parsable and whether data was appended |
| `F` | Format definition for a uORB message |
| `I` | Information metadata, such as hardware and software versions |
| `P` | Parameter value |
| `A` | Subscription that assigns an ID to a message name |
| `D` | Logged binary data for a subscribed message |
| `L` | Logged string message, such as a PX4 warning or error |
| `S` | Synchronization marker, used to recover from a corrupt message |
| `O` | Dropout marker |

ULog uses little-endian encoding for all binary types. Every message format used in a subscription must include a `uint64_t timestamp` field in microseconds, and it must be monotonically increasing for a given subscription. [1]

### Security-Relevant Topics

Exact topic names and fields vary by PX4 version and vehicle configuration. Older logs, such as the sample shipped with pyulog, contain topics like `control_state` and `ekf2_innovations`, while newer versions use different names. [2][5] These topics are commonly valuable:

- `sensor_combined`
- `vehicle_attitude`
- `vehicle_local_position`
- GNSS: `vehicle_gps_position` / `sensor_gps` in PX4 up to v1.18, `sensor_gnss` / `vehicle_gnss` on the current `main` branch [9][10]
- `actuator_outputs`
- `battery_status`
- `cpuload`
- `telemetry_status`
- `estimator_status`, plus estimator innovation topics
- Logged string messages

A PX4-based research testbed used ULog extraction of raw IMU data, state estimation, and actuator-control signals to compare simulated and real flights, with the goal of establishing quantitative baselines that separate natural physical variability from anomalous or adversarial behavior. [6]

---

## 3. Why ULog Logs Are Valuable for Cyber-Physical Analysis

ULog is valuable because it preserves a time-aligned record of what the flight controller believed, commanded, and observed.

A single sensor reading is weak evidence. A correlated set of readings is much stronger. For example:

- An IMU spike may indicate vibration, an impact, a sensor glitch, or injected data.
- A GNSS jump may indicate multipath, poor satellite geometry, a fix-quality issue, or spoofing.
- A battery-voltage drop may indicate high current draw, a failing pack, a loose connector, or manipulated power telemetry.
- An actuator anomaly may indicate motor failure, ESC behavior, control instability, or an inconsistent actuation path.

The uORB message bus is a central internal attack surface. If an adversary performs false-data injection against a peripheral sensor, the malicious values can propagate through uORB into the flight controller, which is why high-frequency ULog extraction provides the data layer needed to monitor such cyber-physical exploitation. [6]

### 3.1 Physical Ground Truth vs Individual Sensors

No individual telemetry channel should be treated as ground truth. A robust analysis correlates independent channels:

```text
IMU  +  Attitude  +  Position  +  Velocity  +  Actuators  +  Battery  +  Logs
```

The question is not:

> “Is this IMU value strange?”

The question is:

> “Does this IMU value agree with the vehicle’s reported attitude, actuator output, velocity, and mission context?”

### 3.2 Why Onboard Logs Remain Valuable

An attacker may manipulate a companion computer, spoof a peripheral, interfere with a radio link, or tamper with a telemetry stream. Ground-station logs only reflect what passed through the radio link, and may include packet loss, irregular sampling, and retransmissions. [7] The onboard ULog record can preserve the flight controller’s own view of the event at a much higher rate.

That does not make ULog invulnerable. Logs can be truncated, deleted, or manipulated if an adversary controls the flight controller or storage subsystem. However, when the log is available and its integrity can be assessed, it provides a powerful reconstruction point.

### 3.3 Semantic Value of ULog

ULog does not merely record values. It records relationships:

- Sensor input versus estimator output
- Estimated state versus commanded control
- Commanded output versus observed vehicle response
- Battery voltage versus current and capacity
- GNSS position versus velocity and elapsed time
- System warnings versus telemetry anomalies

This allows an analyst to reconstruct the lifecycle of a flight event, not merely observe an isolated outlier.

### 3.4 Candidate Detection Targets

ULog-based analysis can help surface several cyber-physical patterns:

**Sensor Fault Injection**
- Abrupt IMU, barometer, or magnetometer discontinuities
- Sensor values inconsistent with vehicle motion
- Estimator innovations increasing after a sensor anomaly

**GNSS Spoofing or Jamming**
- Position jumps inconsistent with reported velocity
- Sudden changes in satellite count, fix type, or HDOP
- Divergence between GNSS-derived and inertial/local position estimates

**Power Manipulation**
- Voltage sag inconsistent with current draw
- Capacity estimates that decrease too quickly or too slowly
- Battery warnings correlated with unusual actuator behavior

**Actuation Integrity Issues**
- Motor or servo outputs inconsistent with attitude error
- Oscillations that begin without a corresponding physical disturbance
- Commands that do not produce the expected vehicle response

**Communication Anomalies**
- Irregular message intervals
- Repeated commands or replay-like patterns
- Link-quality degradation correlated with control anomalies

Repeated commands or abnormal sequence behavior can indicate replay-like activity, but they can also result from retransmission, parser effects, operator repetition, or unstable radio communication, so sequence repetition alone is not proof of an attack. Cross-check them with onboard ULog data, system-status messages, and mission context. [7]

> ULog analysis does not ask, “Is this value suspicious?” It asks, **“Does this value remain consistent with the physical and control-loop behavior of the vehicle?”**

---

## 4. Threat Model for Embedded Flight Systems

An embedded-flight-controller threat model should assume that an adversary does not always need to compromise the autopilot directly. In many realistic scenarios, the attacker targets a peripheral, a sensor, a communication path, a power subsystem, or a companion computer.

### Assets and Adversaries

The effects below are illustrative scenarios for threat modeling, not observed incidents.

| Asset | Security concern | Example adversarial effect |
|---|---|---|
| IMU | False acceleration or rotation data | Vibration injection, spoofed inertial readings, or sensor fault injection |
| GNSS receiver | Position, velocity, and time integrity | Jamming, spoofing, delayed fixes, or manipulated coordinates |
| Barometer | Altitude estimate | Pressure manipulation or sensor degradation |
| Magnetometer | Heading estimate | Magnetic interference or spoofed compass data |
| Battery monitor | Voltage, current, and capacity integrity | Voltage-sag spoofing, current-reporting manipulation, or premature failsafe |
| Telemetry link | Confidentiality, integrity, availability | Replay, command injection, packet loss, or link flooding |
| Companion computer | Data exfiltration or malicious telemetry injection | Compromised payload computer feeding false information into the system |
| Flight log | Forensic integrity | Log truncation, timestamp manipulation, or selective deletion |

### Attack Surfaces

- Physical access to the flight controller, SD card, or peripherals
- Compromised companion computer or payload
- Malicious or compromised sensor driver
- GNSS spoofing or jamming
- MAVLink or telemetry-link manipulation
- Power-monitoring manipulation
- Supply-chain compromise of components or firmware
- Insider access to ground-control infrastructure

### Analysis Philosophy

A defensible analysis pipeline should be deterministic, explainable, and safety-aware.

```text
.ulg file
   |
   +--> Validate ULog header, flags, and file integrity
   |
   +--> Parse selected uORB topics with pyulog
   |
   +--> Normalize timestamps and align channels
   |
   +--> Compute physical residuals and rate limits
   |
   +--> Apply robust statistical thresholds
   |
   +--> Correlate alerts across independent channels
   |
   +--> Produce analyst-readable incident timeline
```

The objective is not to declare an event malicious from one chart. The objective is to generate a prioritized investigation window supported by corroborating evidence.

---

## 5. Heuristics for Telemetry Anomaly Detection

The thresholds in this section are starting points, not validated detectors. They depend on the platform and the mission, and should be calibrated on normal flights of the same vehicle before they are trusted. [7]

### 5.1 Timestamp Integrity

Timestamps are foundational. If timestamps repeat, reverse, or contain unexplained gaps, downstream analysis becomes unreliable.

Look for:

- Negative time deltas
- Duplicate timestamps
- Abrupt sampling gaps
- Non-monotonic sequences
- Dropout events
- Timestamp discontinuities correlated with system warnings

ULog includes dropout messages that mark lost logging messages; these can occur when the device is not fast enough. [1] A gap is not proof of attack. It may reflect logging configuration, sensor rate, system load, or a legitimate dropout.

### 5.2 IMU Spike Detection

The IMU is one of the most important cyber-physical telemetry sources. It captures acceleration and angular rate, which should remain consistent with the vehicle’s motion and control response.

A simple robust approach is to measure the magnitude of the acceleration vector and compare it with gravitational acceleration:

```python
magnitude = np.sqrt(ax**2 + ay**2 + az**2)
residual = magnitude - 9.80665
```

Then flag samples whose residual deviates from the median by more than a multiple of the median absolute deviation (MAD):

```python
median = np.median(residual)
mad = np.median(np.abs(residual - median))
threshold = 8 * (1.4826 * mad + 1e-6)
flagged = np.abs(residual - median) > threshold
```

The acceleration magnitude only equals gravity in steady flight; during aggressive maneuvers it legitimately deviates. The factor of 8 is a heuristic starting point to tune per airframe and flight phase.

For context, PX4’s own flight-log guidance treats vibration with a peak-to-peak above roughly 2–3 m/s² as strong. [5] `sensor_combined` also provides an `accelerometer_clipping` bitfield that flags per-axis clipping. [8]

High residual values may indicate:

- Hard landing or impact
- Propeller imbalance
- Mechanical vibration
- Sensor glitch
- Electromagnetic disturbance
- Fault injection or spoofing

An IMU anomaly alone is not conclusive. Correlate it with attitude, actuator output, vibration estimates, flight mode, and logged warnings.

### 5.3 GNSS Movement Consistency

GNSS position should agree, within physical limits, with reported velocity and elapsed time. A basic check estimates implied horizontal displacement from consecutive coordinates and compares it with the horizontal velocity reported by the receiver:

```python
implied_speed = displacement / elapsed_time
reported_speed = np.sqrt(vn**2 + ve**2)
```

Suspicious indicators include:

- Position changes faster than the vehicle could physically travel
- Sudden coordinate discontinuities
- GNSS velocity inconsistent with local-position velocity
- Fix-quality degradation preceding or following a jump
- Position divergence from inertial or visual odometry

PX4 GNSS messages also expose receiver-reported `jamming_state` and `spoofing_state`, along with `fix_type`, `hdop`, `eph`, `epv`, and `satellites_used`. [9][10] The enumerated values and some field names changed between PX4 versions (for example, the `main` branch renamed `SensorGps` to `SensorGnss` and uses `latitude`, `longitude`, `vel_north`, and `vel_east`), so check the message definition for the PX4 version that produced your log. These states are the receiver’s own assessment, which depends on the hardware and firmware: treat a “detected” value as a strong lead and an “OK” value as no guarantee.

A GNSS jump is not automatically spoofing. Multipath, poor satellite geometry, coordinate-format issues, and fix-quality changes can create apparent discontinuities. Treat it as an investigation trigger, not a verdict. [7]

### 5.4 Battery and Power Consistency

Battery telemetry should be internally coherent. Check whether:

- Voltage drops correlate with current increases
- Remaining capacity decreases at a plausible rate
- Warnings align with voltage, current, and flight phase
- Voltage recovers implausibly after a sustained sag
- Current remains near zero while reported consumption rises

A battery anomaly may be caused by a real hardware issue, cold temperature, high load, or poor calibration. It may also indicate tampered power telemetry. Voltage-drop thresholds should be calibrated on the battery type and the observed current draw, not taken as universal constants. [7]

### 5.5 Actuator Response Consistency

Actuator outputs should correlate with control commands and vehicle response. For a quadcopter, a sudden change in motor output should generally produce an observable change in attitude or angular rate. If actuator output changes dramatically while attitude remains static, investigate:

- ESC or motor failure
- Control allocation issues
- Sensor or estimator inconsistency
- Command injection
- Physical obstruction
- Log synchronization problems

### 5.6 Log Message Correlation

PX4 log messages provide essential context. ULog logged-string messages use severity levels from EMERG to DEBUG; levels 0 through 4 correspond to emergency, alert, critical, error, and warning conditions. [1]

Look for correlations such as:

- IMU anomaly followed by estimator warning
- GNSS jump followed by GPS accuracy or fix-quality message
- Battery sag followed by power warning or failsafe
- Actuator anomaly followed by ESC, mixer, or control-allocation error
- Telemetry loss followed by command or link-status anomaly

> **Red Flag:** a telemetry anomaly that is followed by a system warning, failsafe, or abrupt control-mode change.

---

## 6. Practical pyulog Workflow

Install the official parser:

```bash
python -m venv .venv
source .venv/bin/activate
pip install pyulog pandas numpy matplotlib
```

`pyulog` provides a Python library and command-line tools including `ulog_info`, `ulog_messages`, `ulog_params`, `ulog2csv`, and `ulog2kml`. [2][5]

### Download a Reproducible Sample

The pyulog repository includes a test sample used in its `ulog_info` documentation examples:

```bash
curl -L -o sample.ulg \
  https://github.com/PX4/pyulog/raw/main/test/sample.ulg
```

The documented output for this file lists topics such as `sensor_combined`, `vehicle_attitude`, `vehicle_local_position`, `actuator_outputs`, `cpuload`, `telemetry_status`, and `estimator_status`, but **no GPS or battery topic**. [2][5] The GNSS and battery checks below therefore need a different log.

For real-world datasets, PX4 Flight Review hosts publicly available logs under the CC-BY PX4 license, covering different vehicle types, PX4 versions, boards, and flight modes. They can be downloaded in bulk with the `download_logs.py` script, which supports filtering. [3][4]

### Inspect the Log

```bash
ulog_info sample.ulg
ulog_messages sample.ulg
ulog_params sample.ulg
```

`ulog_info` reports logging duration, dropout count and duration, metadata, and the available message topics with sample counts. [2][5]

### Load Selected Topics

Timestamps are expressed relative to the log start, so that data frames and logged messages share the same time base.

```python
import numpy as np
import pandas as pd
from pyulog import ULog


TOPICS = [
    "sensor_combined",
    "vehicle_attitude",
    "vehicle_local_position",
    "vehicle_gps_position",  # PX4 <= 1.18; use "vehicle_gnss" or "sensor_gnss" on newer builds
    "actuator_outputs",
    "battery_status",
    "cpuload",
    "telemetry_status",
]


def topic_to_dataframe(log, topic_name, multi_id=0):
    matches = [
        d for d in log.data_list
        if d.name == topic_name and d.multi_id == multi_id
    ]

    if not matches:
        return None

    df = pd.DataFrame(matches[0].data)

    if "timestamp" not in df.columns:
        return None

    # Keep the original order: sorting here would hide non-monotonic timestamps.
    df["time_s"] = (df["timestamp"].astype("int64") - log.start_timestamp) / 1e6
    return df.reset_index(drop=True)


log = ULog("sample.ulg")

frames = {}

for topic in TOPICS:
    df = topic_to_dataframe(log, topic)

    if df is not None:
        frames[topic] = df
        print(f"{topic}: {len(df)} samples")
```

### Validate Timestamps

```python
def timestamp_audit(df, expected_min_hz=10):
    ts = df["timestamp"].to_numpy(dtype=np.int64)

    if len(ts) < 2:
        return {"status": "insufficient_data"}

    deltas_us = np.diff(ts)
    median_interval_us = float(np.median(deltas_us))

    if median_interval_us <= 0:
        return {"status": "invalid_median_interval"}

    return {
        "status": "ok",
        "samples": len(ts),
        "negative_timestamp_steps": int(np.sum(deltas_us < 0)),
        "duplicate_timestamps": int(np.sum(deltas_us == 0)),
        "median_interval_ms": median_interval_us / 1000.0,
        "gaps_over_threshold": int(np.sum(deltas_us > 1e6 / expected_min_hz)),
        "max_gap_ms": float(deltas_us.max() / 1000.0),
    }


for name, df in frames.items():
    print(name, timestamp_audit(df, expected_min_hz=10))
```

### Detect IMU Spikes

Array fields such as `accelerometer_m_s2` (a `float32[3]`) appear as one column per element: `accelerometer_m_s2[0]`, `accelerometer_m_s2[1]`, and `accelerometer_m_s2[2]`. [8]

```python
def imu_security_report(df, k=8.0):
    cols = [
        "accelerometer_m_s2[0]",
        "accelerometer_m_s2[1]",
        "accelerometer_m_s2[2]",
    ]

    if not set(cols).issubset(df.columns):
        return {"status": "missing_imu_fields"}

    ax, ay, az = (df[c].to_numpy(dtype=float) for c in cols)

    magnitude = np.sqrt(ax**2 + ay**2 + az**2)
    residual = magnitude - 9.80665

    median = np.median(residual)
    mad = np.median(np.abs(residual - median))
    threshold = k * (1.4826 * mad + 1e-6)

    idx = np.where(np.abs(residual - median) > threshold)[0]

    return {
        "status": "ok",
        "samples": len(magnitude),
        "max_acceleration_m_s2": float(magnitude.max()),
        "deviation_threshold_m_s2": float(threshold),
        "spike_count": int(len(idx)),
        "first_spike_time_s": (
            float(df["time_s"].iloc[idx[0]]) if len(idx) else None
        ),
    }


if "sensor_combined" in frames:
    print(imu_security_report(frames["sensor_combined"]))
```

### Detect GNSS Movement Anomalies

Run this on a log that contains GPS data (not the pyulog sample). The function accepts the field names used by PX4 up to v1.18 (`latitude_deg`, `vel_n_m_s`, or the older integer `lat`/`lon` scaled by 1e7) and by the current `main` branch (`latitude`, `vel_north`). [9][10]

```python
EARTH_RADIUS_M = 6_371_000.0


def _first_present(df, names):
    for name in names:
        if name in df.columns:
            return name
    return None


def gnss_jump_report(df, max_speed_mps=80.0, margin_mps=5.0):
    lat_col = _first_present(df, ["latitude_deg", "latitude"])
    lon_col = _first_present(df, ["longitude_deg", "longitude"])

    if lat_col and lon_col:
        lat_deg = df[lat_col].to_numpy(dtype=float)
        lon_deg = df[lon_col].to_numpy(dtype=float)
    elif {"lat", "lon"}.issubset(df.columns):
        lat_deg = df["lat"].to_numpy(dtype=float) / 1e7
        lon_deg = df["lon"].to_numpy(dtype=float) / 1e7
    else:
        return {"status": "missing_gnss_fields"}

    vn_col = _first_present(df, ["vel_n_m_s", "vel_north"])
    ve_col = _first_present(df, ["vel_e_m_s", "vel_east"])

    if not (vn_col and ve_col):
        return {"status": "missing_gnss_velocity"}

    vn = df[vn_col].to_numpy(dtype=float)
    ve = df[ve_col].to_numpy(dtype=float)

    lat = np.radians(lat_deg)
    lon = np.radians(lon_deg)

    dt_s = np.diff(df["time_s"].to_numpy(dtype=float))
    dt_s[dt_s <= 0] = np.nan

    north_m = EARTH_RADIUS_M * np.diff(lat)
    east_m = EARTH_RADIUS_M * np.diff(lon) * np.cos(lat[:-1])
    displacement_m = np.sqrt(north_m**2 + east_m**2)

    implied_speed_mps = displacement_m / dt_s
    reported_speed_mps = np.sqrt(vn[:-1]**2 + ve[:-1]**2)

    with np.errstate(invalid="ignore"):
        idx = np.where(
            (implied_speed_mps > max_speed_mps)
            & ((implied_speed_mps - reported_speed_mps) > margin_mps)
        )[0]

    return {
        "status": "ok",
        "samples": len(df),
        "max_implied_speed_mps": float(np.nanmax(implied_speed_mps)),
        "max_reported_speed_mps": float(np.nanmax(reported_speed_mps)),
        "suspicious_jump_count": int(len(idx)),
        "first_suspicious_time_s": (
            float(df["time_s"].iloc[idx[0] + 1]) if len(idx) else None
        ),
    }


if "vehicle_gps_position" in frames:
    print(gnss_jump_report(frames["vehicle_gps_position"]))
```

### Correlate Anomalies with PX4 Messages

The specification stores the log level as an ASCII character (`'0'` to `'7'`). [1] Depending on the pyulog version, `log_level` may be returned as the raw character code or as the numeric level, so the function below normalizes both.

```python
def security_messages(log, max_level=4):
    events = []

    for message in log.logged_messages:
        level = message.log_level
        if level >= ord("0"):          # ASCII '0'..'7' -> 0..7
            level -= ord("0")

        if level <= max_level:
            events.append(
                {
                    "time_s": (message.timestamp - log.start_timestamp) / 1e6,
                    "level": level,
                    "message": message.message,
                }
            )

    return sorted(events, key=lambda event: event["time_s"])


for event in security_messages(log)[:25]:
    print(f"{event['time_s']:.3f}s  level={event['level']}  {event['message']}")
```

### Minimal ULog Header Validator

```python
import struct


ULOG_MAGIC = b"\x55\x4c\x6f\x67\x01\x12\x35"


def validate_ulog_header(path):
    with open(path, "rb") as f:
        header = f.read(16)

    if len(header) < 16:
        raise ValueError("File too short for a ULog header")

    magic = header[:7]
    version = header[7]
    start_timestamp_us = struct.unpack("<Q", header[8:16])[0]

    return {
        "valid_magic": magic == ULOG_MAGIC,
        "format_version": version,
        "start_timestamp_us": start_timestamp_us,
    }


print(validate_ulog_header("sample.ulg"))
```

A robust parser must refuse logs with unknown incompatible flag bits, ignore unknown message types, discard a final unfinished message in truncated files, and treat appended data as part of the regular data section. [1]

---

## 7. Advanced Considerations

### 7.1 Evasion Techniques

A sophisticated adversary may avoid obvious signatures by:

- Producing gradual rather than abrupt telemetry changes
- Manipulating only one sensor while preserving consistency with another
- Targeting short time windows
- Exploiting legitimate environmental effects, such as vibration or RF interference
- Truncating or selectively removing logs
- Compromising the companion computer rather than the flight controller

This is the same trade-off studied in the testbed research: if a detection threshold is set too tight, benign noise triggers false positives; if it is widened without justification, an attacker can hide below it. [6]

### 7.2 Log Integrity

ULog analysis is powerful only if the log itself is trustworthy. Preserve:

- Original `.ulg` files
- File hashes
- Download timestamps
- Vehicle and flight metadata
- Parameter snapshots
- Companion-computer logs
- Ground-station telemetry
- Maintenance and configuration history

Do not rely solely on CSV exports, screenshots, or third-party visualizations for incident response. If a log ends abruptly in flight, rule out a power failure or an operating-system hard fault first; on STM32-based autopilots, hard faults are written to the SD card as `fault_*.log`. [5]

### 7.3 Where ULog Analysis Falls Short

ULog analysis is not a silver bullet.

- **It is still heuristic.** An IMU spike, GNSS jump, or voltage sag is a signal, not proof of compromise.
- **Published evidence is limited.** The related MAVLink-telemetry study validates its detectors partly on generated fixtures and presents them as a screening pipeline, not an operational intrusion-detection system. [7] The PX4 testbed study quantifies baselines but leaves attack datasets and IDS development to future work. [6]
- **Environmental effects create false positives.** Wind, vibration, poor GNSS geometry, and battery aging can resemble adversarial behavior.
- **A snapshot has no history.** A single log shows one flight; longitudinal baselines are needed to distinguish unusual behavior from a vehicle-specific normal profile.
- **Log compromise undermines the evidence.** If an attacker controls the logger or storage path, timestamp and message integrity must be assessed carefully.
- **Detection requires context.** Flight mode, mission type, payload, weather, and airframe configuration materially change what is normal.

None of this makes ULog analysis less valuable. It means it belongs in a layered strategy, not as a standalone verdict.

---

## 8. Synthesis: Building Reliable Analysis

No single telemetry channel is sufficient. A stronger workflow combines:

- ULog anomaly screening
- Physical-consistency checks
- Sensor-fusion residuals
- Actuator-response correlation
- Battery and power analytics
- PX4 warning and error correlation
- Ground-station telemetry
- Maintenance and configuration history

**Core Principle:** malicious or faulty telemetry stands out not by presence, but by inconsistency.

### Closing Thoughts

PX4 ULog files give security teams a high-fidelity view of the cyber-physical feedback loop: sensors feed estimates, estimates feed control, and control changes the vehicle’s physical state.

A robust telemetry-security workflow correlates those signals, respects physical constraints, and treats anomalies as investigation triggers rather than automatic conclusions. A flight log is structured and time-aligned, and it often carries useful security signals, but a careful adversary may leave very few of them.

---

### References

1. PX4 Documentation — *ULog File Format*: [docs.px4.io/main/en/dev_log/ulog_file_format.html](https://docs.px4.io/main/en/dev_log/ulog_file_format.html)
2. PX4/pyulog — Official Python ULog parser and CLI tools: [github.com/PX4/pyulog](https://github.com/PX4/pyulog)
3. PX4 Flight Review — Public ULog browser: [logs.px4.io/browse](https://logs.px4.io/browse)
4. PX4 Documentation — *Statistical Flight Log Analysis*: [docs.px4.io/v1.18/en/dev_log/flight_log_analysis_statistical.html](https://docs.px4.io/v1.18/en/dev_log/flight_log_analysis_statistical.html)
5. PX4 Documentation — *Flight Log Analysis*: [docs.px4.io/v1.18/en/log/flight_log_analysis.html](https://docs.px4.io/v1.18/en/log/flight_log_analysis.html)
6. Kose, K. et al. — *A UAV Testbed for Diagnosing Hardware Vulnerabilities: Quantifying Sim-to-Real Discrepancies in PX4 Flight Logs*, Sensors 2026, 26(10), 3188: [pmc.ncbi.nlm.nih.gov/articles/PMC13210567](https://pmc.ncbi.nlm.nih.gov/articles/PMC13210567/)
7. Dymora, P., Mazurek, M., Nycz, B. — *Anomaly detection in micro air vehicle link telemetry logs of unmanned aerial vehicles using data analytics methods*, Advances in Science and Technology Research Journal 2026, 20(11), 28–43: [astrj.com](https://www.astrj.com/pdf-225642-148927?filename=Anomaly-detection-in-micr.pdf)
8. PX4 Documentation — *SensorCombined (uORB message)*: [docs.px4.io/main/en/msg_docs/SensorCombined.html](https://docs.px4.io/main/en/msg_docs/SensorCombined.html)
9. PX4 Documentation — *SensorGps (uORB message)*, PX4 v1.18: [docs.px4.io/v1.18/en/msg_docs/SensorGps.html](https://docs.px4.io/v1.18/en/msg_docs/SensorGps.html)
10. PX4 Documentation — *SensorGnss (uORB message)*, `main` branch: [docs.px4.io/main/en/msg_docs/SensorGnss.html](https://docs.px4.io/main/en/msg_docs/SensorGnss.html)