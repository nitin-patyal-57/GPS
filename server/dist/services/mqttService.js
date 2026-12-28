"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseGpsMetrics = parseGpsMetrics;
exports.initMqttService = initMqttService;
exports.publishOtaPayload = publishOtaPayload;
exports.publishLedCommand = publishLedCommand;
exports.publishStatusCommand = publishStatusCommand;
exports.getMqttStatus = getMqttStatus;
const mqtt_1 = __importDefault(require("mqtt"));
const database_1 = require("./database");
const mqttCerts_1 = require("./mqttCerts");
const AWS_IOT_ENDPOINT = process.env.MQTT_BROKER_URL || 'mqtts://avj249ldc7joq-ats.iot.ap-south-1.amazonaws.com:8883';
// Production topics
const TOPIC_SOUNDBOX_METRICS = 'soundbox_dev/+/metrics';
const TOPIC_SOUNDBOX_ACK = 'soundbox_dev/+/ack';
const TOPIC_SOUNDBOX_OTA_ACK = 'soundbox_dev/+/ota/ack';
const TOPIC_WEGW_ACK = 'wegw/+/ack';
const TOPIC_WEGW_OTA_ACK = 'wegw/+/ota/ack';
const TOPIC_ROOT_ACK = '/ack';
const TOPIC_PLUS_ACK = '+/ack';
const TOPIC_SOUNDBOX_CMD_PREFIX = 'soundbox_dev/';
const TOPIC_TARGET_METRICS = 'soundbox_dev/861185084122941/metrics';
const TOPIC_LEGACY_GPS_UPLINK = 'wegw/+/gps/nmea';
const TOPIC_TARGET_GPS_NMEA = 'wegw/861185084122941/gps/nmea';
let mqttClient = null;
let broadcastFn = null;
const recentNmeaDedupe = new Map();
const recentMetricsDedupe = new Map();
function parseNmeaCoord(val, dir) {
    if (!val || !dir)
        return 0;
    const dotIndex = val.indexOf('.');
    if (dotIndex < 2)
        return 0;
    const degDigits = dir === 'N' || dir === 'S' ? 2 : 3;
    const degrees = parseFloat(val.substring(0, degDigits));
    const minutes = parseFloat(val.substring(degDigits));
    if (isNaN(degrees) || isNaN(minutes))
        return 0;
    let decimal = degrees + minutes / 60.0;
    if (dir === 'S' || dir === 'W')
        decimal = -decimal;
    return parseFloat(decimal.toFixed(6));
}
function extractNmeaText(rawPayload) {
    const trimmed = rawPayload.trim();
    if (trimmed.startsWith('{')) {
        try {
            const obj = JSON.parse(trimmed);
            const candidate = obj.nmea ||
                obj.raw ||
                obj.data ||
                obj.sentence ||
                obj.sentences ||
                obj.payload ||
                obj.gps_nmea ||
                obj.message;
            if (typeof candidate === 'string') {
                return candidate.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n');
            }
            if (Array.isArray(candidate)) {
                return candidate.join('\n');
            }
        }
        catch { }
    }
    return trimmed.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n');
}
function parseNmeaPayload(rawPayload) {
    // First check if JSON carries direct lat/lon fields alongside or instead of NMEA
    if (rawPayload.trim().startsWith('{')) {
        try {
            const obj = JSON.parse(rawPayload);
            const g = obj.gps || obj;
            const directLat = parseNum(g.latitude ?? g.lat, NaN);
            const directLon = parseNum(g.longitude ?? g.lon ?? g.lng, NaN);
            if (!isNaN(directLat) && !isNaN(directLon)) {
                const speed = parseNum(g.speed_kmph ?? g.speedKmph ?? g.speed, 0);
                const heading = parseNum(g.heading_deg ?? g.headingDeg ?? g.heading ?? g.course, 0);
                const satellites = parseNum(g.satellites ?? g.sats, 0);
                const altitude = parseNum(g.altitude_m ?? g.altitudeM ?? g.altitude ?? g.alt, 0);
                const hdop = parseNum(g.hdop, 1.0);
                const isFixed = directLat !== 0 || directLon !== 0 || Boolean(g.isFixed || g.status === 'FIXED');
                return {
                    latitude: directLat,
                    longitude: directLon,
                    speed,
                    heading,
                    satellites,
                    altitude,
                    hdop,
                    fixType: isFixed ? (g.fix_type || g.fixType || '3D') : 'NONE',
                    isFixed,
                    rawNmea: typeof (obj.nmea || obj.raw) === 'string' ? String(obj.nmea || obj.raw) : rawPayload.trim(),
                };
            }
        }
        catch { }
    }
    const nmeaText = extractNmeaText(rawPayload);
    const lines = nmeaText
        .split(/\r?\n/)
        .map((l) => {
        const idx = l.indexOf('$');
        return idx >= 0 ? l.substring(idx).trim() : '';
    })
        .filter((l) => l.startsWith('$'));
    if (lines.length === 0)
        return null;
    let latitude = 0;
    let longitude = 0;
    let altitude = 0;
    let speed = 0;
    let heading = 0;
    let satellites = 0;
    let hdop = 1.0;
    let fixQuality = 0;
    let rmcValid = false;
    let gllValid = false;
    let gsaFixMode = 1;
    const gsvSatsByTalker = new Map();
    for (const line of lines) {
        const cleanLine = line.split('*')[0];
        const parts = cleanLine.split(',');
        if (!parts[0] || parts[0].length < 6)
            continue;
        const talker = parts[0].substring(1, 3).toUpperCase();
        const sentenceType = parts[0].substring(3).toUpperCase();
        if (sentenceType === 'GGA') {
            if (parts[2] && parts[3] && parts[4] && parts[5]) {
                const lat = parseNmeaCoord(parts[2], parts[3]);
                const lon = parseNmeaCoord(parts[4], parts[5]);
                if (lat !== 0 || lon !== 0) {
                    latitude = lat;
                    longitude = lon;
                }
            }
            fixQuality = parseInt(parts[6] || '0', 10) || 0;
            satellites = parseInt(parts[7] || '0', 10) || satellites;
            const parsedHdop = parseFloat(parts[8] || '');
            if (!isNaN(parsedHdop))
                hdop = parsedHdop;
            const parsedAlt = parseFloat(parts[9] || '');
            if (!isNaN(parsedAlt))
                altitude = parsedAlt;
        }
        else if (sentenceType === 'RMC') {
            if (parts[2] === 'A')
                rmcValid = true;
            if (parts[3] && parts[4] && parts[5] && parts[6]) {
                const lat = parseNmeaCoord(parts[3], parts[4]);
                const lon = parseNmeaCoord(parts[5], parts[6]);
                if (lat !== 0 || lon !== 0) {
                    latitude = lat;
                    longitude = lon;
                }
            }
            const speedKnots = parseFloat(parts[7] || '0');
            if (!isNaN(speedKnots))
                speed = parseFloat((speedKnots * 1.852).toFixed(2));
            const cog = parseFloat(parts[8] || '0');
            if (!isNaN(cog))
                heading = parseFloat(cog.toFixed(1));
        }
        else if (sentenceType === 'GLL') {
            if (parts[6] === 'A')
                gllValid = true;
            if (parts[1] && parts[2] && parts[3] && parts[4]) {
                const lat = parseNmeaCoord(parts[1], parts[2]);
                const lon = parseNmeaCoord(parts[3], parts[4]);
                if (lat !== 0 || lon !== 0) {
                    latitude = lat;
                    longitude = lon;
                }
            }
        }
        else if (sentenceType === 'VTG') {
            const cog = parseFloat(parts[1] || '');
            if (!isNaN(cog))
                heading = parseFloat(cog.toFixed(1));
            const speedKmh = parseFloat(parts[7] || '');
            if (!isNaN(speedKmh))
                speed = parseFloat(speedKmh.toFixed(2));
        }
        else if (sentenceType === 'GSA') {
            const mode = parseInt(parts[2] || '1', 10);
            if (!isNaN(mode))
                gsaFixMode = mode;
            const parsedHdop = parseFloat(parts[16] || '');
            if (!isNaN(parsedHdop))
                hdop = parsedHdop;
        }
        else if (sentenceType === 'GSV') {
            const satsInView = parseInt(parts[3] || '0', 10);
            if (!isNaN(satsInView) && satsInView > 0) {
                const prev = gsvSatsByTalker.get(talker) || 0;
                if (satsInView > prev)
                    gsvSatsByTalker.set(talker, satsInView);
            }
        }
    }
    if (satellites === 0 && gsvSatsByTalker.size > 0) {
        let totalInView = 0;
        for (const c of gsvSatsByTalker.values())
            totalInView += c;
        satellites = totalInView;
    }
    const isFixed = fixQuality > 0 || rmcValid || gllValid || (latitude !== 0 && longitude !== 0);
    const fixType = gsaFixMode === 3 ? '3D' : gsaFixMode === 2 ? '2D' : isFixed ? '3D' : 'NONE';
    return {
        latitude,
        longitude,
        speed,
        heading,
        satellites,
        altitude,
        hdop,
        fixType,
        isFixed,
        rawNmea: lines.join('\n'),
    };
}
function parseNum(v, fallback = 0) {
    if (v === '' || v === undefined || v === null)
        return fallback;
    const n = Number(v);
    return isNaN(n) ? fallback : n;
}
function parseBool(v) {
    if (typeof v === 'boolean')
        return v;
    if (typeof v === 'number')
        return v === 1;
    if (typeof v === 'string') {
        const s = v.toLowerCase().trim();
        return s === 'y' || s === 'yes' || s === 'true' || s === '1' || s === 'fixed';
    }
    return false;
}
/**
 * Parses GPS Metrics packet directly conforming to user payload
 */
function parseGpsMetrics(json, imei, now) {
    const g = json.gps || {};
    const lat = parseNum(g.latitude, 0);
    const lon = parseNum(g.longitude, 0);
    const isFixed = g.status === 'FIXED' || (lat !== 0 && lon !== 0);
    const speed = parseNum(g.speed_kmph, 0);
    const p = json.power || {};
    const batMv = parseNum(p.bat_v, 4222);
    const batPercentage = parseNum(p.bat_lvl, 100);
    const isLowBat = typeof p.low_battery === 'boolean' ? p.low_battery : (batMv < 3400);
    const c = json.cellular || {};
    const acc = json.accelerometer || {};
    const dev = json.device || {};
    const isMoving = speed > 1.5 || parseBool(acc.motion);
    return {
        deviceId: imei,
        deviceName: dev.model_id ? `${dev.model_id} (${imei})` : `GPS-${imei.slice(-4)}`,
        status: isLowBat ? 'warning' : 'online',
        motionState: isMoving ? 'moving' : 'stationary',
        lastSeen: now,
        device: {
            imei,
            modelId: dev.model_id || 'GW1NS-4',
            serialNumber: dev.serial_no || '',
            appVersion: dev.app_v || 'WMZ_DEV_1.0.2',
            sdkVersion: dev.sdk_v || 'WM_SDK_C_261008',
            hardwareVersion: dev.hw_v || 'Z636_V1',
            bootReason: dev.boot_reason || 'power-off charging',
            uptimeSec: parseNum(dev.uptime_sec, 0),
        },
        power: {
            batteryVoltage: parseFloat((batMv / 1000).toFixed(2)),
            batteryMv: batMv,
            batteryPercentage: batPercentage,
            isCharging: parseBool(p.charging),
            isUsbConnected: parseBool(p.usb),
            isExternalPower: parseBool(p.ext_power),
            extPowerVoltage: p.ext_power_v || '',
            isLowBattery: isLowBat,
        },
        cellular: {
            operator: c.operator || 'IND airtel',
            networkType: c.net_t || 'LTE',
            rssi: parseNum(c.rssi, 29),
            rsrp: parseNum(c.rsrp, 52),
            rsrq: parseNum(c.rsrq, 13),
            sinr: parseNum(c.sinr, -4),
            signal: c.signal || 'EXCELLENT',
            signalQuality: c.signal === 'EXCELLENT' ? 5 : c.signal === 'GOOD' ? 4 : c.signal === 'FAIR' ? 3 : 2,
            band: c.band || '3',
            cellId: c.cell_id || '128026133',
            tac: c.tac || '7911',
            mcc: c.mcc || '404',
            mnc: c.mnc || '02',
            imsi: c.imsi || '404022437552332',
            ip4: c.ip4 || '172.18.222.207',
            ip6: c.ip6 || '',
        },
        gps: {
            status: g.status || (isFixed ? 'FIXED' : 'SEARCHING'),
            isFixed,
            latitude: lat,
            longitude: lon,
            altitudeM: parseNum(g.altitude_m, 301.7),
            speedKmph: speed,
            headingDeg: parseNum(g.heading_deg, 183),
            satellites: parseNum(g.satellites, 29),
            hdop: parseNum(g.hdop, 0.6),
            accuracyM: parseNum(g.accuracy_m, 2.9),
            fixType: g.fix_type || '3D',
            lastFix: g.last_fix || now,
            location: g.location || (lat !== 0 ? `${lat.toFixed(5)}, ${lon.toFixed(5)}` : ''),
        },
        accelerometer: {
            status: acc.status || 'OK',
            motion: parseBool(acc.motion),
            xG: parseNum(acc.x_g, -0.008),
            yG: parseNum(acc.y_g, 0.008),
            zG: parseNum(acc.z_g, -1.043),
            harshBrakingCount: parseNum(acc.harsh_braking_count, 0),
            harshAccelerationCount: parseNum(acc.harsh_acceleration_count, 0),
            sharpTurnCount: parseNum(acc.sharp_turn_count, 0),
            impactCount: parseNum(acc.impact_count, 0),
            drivingScore: parseNum(acc.driving_score, 100),
        },
        rtc: json.rtc || now,
    };
}
function handleMqttMessage(topic, messageBuffer) {
    try {
        const rawPayload = messageBuffer.toString('utf-8').trim();
        const now = new Date().toISOString();
        const db = (0, database_1.getDb)();
        // Parse JSON if available
        let parsedJson = null;
        try {
            parsedJson = JSON.parse(rawPayload);
        }
        catch { }
        // A real device ACK MUST be on an /ack or /status or /response topic OR have an explicit device status ("IN_PROGRESS", "SUCCEEDED", etc.)
        // Downlink commands (which only contain url_address/file_sha256 without status on non-ack topics) are strictly ignored!
        const isAckTopic = topic.endsWith('/ack') ||
            topic === '/ack' ||
            topic.includes('/ack') ||
            topic.endsWith('/status') ||
            topic.endsWith('/response');
        const cleanRawStatus = String(parsedJson?.status || '')
            .trim()
            .toUpperCase()
            .replace(/[\s-]+/g, '_');
        const hasDeviceStatus = Boolean(parsedJson &&
            cleanRawStatus &&
            (cleanRawStatus === 'IN_PROGRESS' ||
                cleanRawStatus.includes('PROGRESS') ||
                cleanRawStatus.includes('DOWNLOADING') ||
                cleanRawStatus.includes('FLASHING') ||
                cleanRawStatus.includes('UPDATING') ||
                cleanRawStatus.includes('STARTED') ||
                cleanRawStatus.includes('RUNNING') ||
                cleanRawStatus === 'SUCCEEDED' ||
                cleanRawStatus === 'SUCCESS' ||
                cleanRawStatus === 'DONE' ||
                cleanRawStatus === 'COMPLETED' ||
                cleanRawStatus === 'OK' ||
                cleanRawStatus === 'FAILED' ||
                cleanRawStatus.includes('FAIL') ||
                cleanRawStatus.includes('ERROR')));
        const isDeviceAck = (isAckTopic || hasDeviceStatus) &&
            !topic.endsWith('/metrics') &&
            !topic.endsWith('/gps/nmea') &&
            !topic.includes('/gps/');
        if (isDeviceAck) {
            console.log(`[MQTT OTA ACK] Received on topic "${topic}": ${rawPayload}`);
            const ackJson = parsedJson || { raw: rawPayload };
            let imeiFromTopic;
            const match = topic.match(/^(?:soundbox_dev|wegw)\/([^/]+)/);
            if (match)
                imeiFromTopic = match[1];
            const deviceId = String(ackJson.imei_number ||
                ackJson.imei ||
                ackJson.deviceId ||
                ackJson.device_id ||
                imeiFromTopic ||
                '').trim();
            const jobId = String(ackJson.jobId || ackJson.job_id || ackJson.id || '').trim();
            const rawOtaType = String(ackJson.ota_type || ackJson.type || ackJson.topic || '').trim().toUpperCase();
            const otaType = rawOtaType.includes('DF') ? 'DF_OTA' : rawOtaType.includes('APP') ? 'APP_OTA' : undefined;
            const status = cleanRawStatus || 'acknowledged';
            try {
                if (typeof db.updateOtaJobAck === 'function') {
                    db.updateOtaJobAck(jobId, deviceId, ackJson);
                }
            }
            catch (err) {
                console.error('[MQTT ACK] DB update error:', err.message);
            }
            if (broadcastFn) {
                broadcastFn('ota_ack', {
                    topic,
                    deviceId,
                    jobId,
                    otaType,
                    status,
                    payload: ackJson,
                    raw: rawPayload,
                    timestamp: now,
                });
            }
            return;
        }
        const metricsMatch = topic.match(/^soundbox_dev\/([^/]+)\/metrics$/);
        if (metricsMatch) {
            const imei = metricsMatch[1];
            // Ignore known stale soundbox/demo devices
            if (imei.startsWith('86750908') || imei === '867509082945058' || imei === '861185084200101') {
                return;
            }
            // Deduplicate overlapping wildcard + explicit topic deliveries within 1s
            const nowMs = Date.now();
            const lastMetricsEntry = recentMetricsDedupe.get(imei);
            if (lastMetricsEntry && lastMetricsEntry.payload === rawPayload && nowMs - lastMetricsEntry.ts < 1000) {
                return;
            }
            recentMetricsDedupe.set(imei, { payload: rawPayload, ts: nowMs });
            try {
                const json = JSON.parse(rawPayload);
                const deviceData = parseGpsMetrics(json, imei, now);
                const existingRow = db.prepare('SELECT * FROM devices WHERE deviceId = ?').get(imei);
                if (existingRow?.data) {
                    try {
                        const prevData = JSON.parse(existingRow.data);
                        if (prevData?.gps?.rawNmea && deviceData.gps) {
                            deviceData.gps.rawNmea = prevData.gps.rawNmea;
                        }
                    }
                    catch { }
                }
                if (deviceData.gps) {
                    deviceData.gps.sourceTopic = topic;
                }
                console.log(`[MQTT Telemetry] ${imei}: Lat=${deviceData.gps.latitude}, Lon=${deviceData.gps.longitude}, Speed=${deviceData.gps.speedKmph} km/h, Satellites=${deviceData.gps.satellites}`);
                // Upsert device into SQLite
                db.prepare(`
          INSERT INTO devices (deviceId, deviceName, status, lastSeen, data, updatedAt)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(deviceId) DO UPDATE SET
            status = excluded.status,
            lastSeen = excluded.lastSeen,
            data = excluded.data,
            updatedAt = excluded.updatedAt
        `).run(imei, deviceData.deviceName, deviceData.status, now, JSON.stringify(deviceData), now);
                // Store in location history
                if (deviceData.gps.latitude !== 0 && deviceData.gps.longitude !== 0) {
                    db.prepare(`
            INSERT INTO device_history 
            (deviceId, latitude, longitude, altitude, speed, heading, accuracy, satellites,
             batteryPercentage, batteryVoltage, signalQuality, rssi, timestamp)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(imei, deviceData.gps.latitude, deviceData.gps.longitude, deviceData.gps.altitudeM, deviceData.gps.speedKmph, deviceData.gps.headingDeg, deviceData.gps.accuracyM, deviceData.gps.satellites, deviceData.power.batteryPercentage, deviceData.power.batteryVoltage, deviceData.cellular.signalQuality, deviceData.cellular.rssi, now);
                }
                // Broadcast to WebSocket clients
                if (broadcastFn) {
                    broadcastFn('device_update', {
                        deviceId: imei,
                        data: deviceData,
                        timestamp: now,
                    });
                }
            }
            catch (e) {
                console.error(`[MQTT] Failed to parse metrics JSON from ${imei}:`, e);
            }
        }
        const nmeaMatch = topic.match(/^wegw\/([^/]+)\/gps\/nmea$/);
        if (nmeaMatch) {
            const imei = nmeaMatch[1];
            if (imei.startsWith('86750908') || imei === '867509082945058' || imei === '861185084200101')
                return;
            // Deduplicate overlapping wildcard + explicit topic deliveries within 1s
            const nowMs = Date.now();
            const lastSeenEntry = recentNmeaDedupe.get(imei);
            if (lastSeenEntry && lastSeenEntry.payload === rawPayload && nowMs - lastSeenEntry.ts < 1000) {
                return;
            }
            recentNmeaDedupe.set(imei, { payload: rawPayload, ts: nowMs });
            const existing = db.prepare('SELECT * FROM devices WHERE deviceId = ?').get(imei);
            try {
                const parsed = parseNmeaPayload(rawPayload);
                if (parsed) {
                    let currentData = null;
                    try {
                        if (existing)
                            currentData = JSON.parse(existing.data);
                    }
                    catch { }
                    const updated = currentData || {
                        deviceId: imei,
                        deviceName: `GW1NS-4 (${imei})`,
                        status: 'online',
                        motionState: parsed.speed > 1.5 ? 'moving' : 'stationary',
                        lastSeen: now,
                        device: {
                            imei,
                            modelId: 'GW1NS-4',
                            serialNumber: '',
                            appVersion: 'WMZ_DEV_1.0.2',
                            sdkVersion: 'WM_SDK_C_261008',
                            hardwareVersion: 'Z636_V1',
                            bootReason: 'nmea-uplink',
                            uptimeSec: 0,
                        },
                        power: {
                            batteryVoltage: 4.2,
                            batteryMv: 4200,
                            batteryPercentage: 100,
                            isCharging: false,
                            isUsbConnected: false,
                            isExternalPower: false,
                            extPowerVoltage: '',
                            isLowBattery: false,
                        },
                        cellular: {
                            operator: 'Cellular',
                            networkType: 'LTE',
                            rssi: 25,
                            rsrp: 0,
                            rsrq: 0,
                            sinr: 0,
                            signal: 'GOOD',
                            signalQuality: 4,
                            band: '3',
                            cellId: '',
                            tac: '',
                            mcc: '404',
                            mnc: '02',
                            imsi: '',
                            ip4: '',
                            ip6: '',
                        },
                        accelerometer: {
                            status: 'OK',
                            motion: parsed.speed > 1.5,
                            xG: 0,
                            yG: 0,
                            zG: -1.0,
                            harshBrakingCount: 0,
                            harshAccelerationCount: 0,
                            sharpTurnCount: 0,
                            impactCount: 0,
                            drivingScore: 100,
                        },
                        rtc: now,
                    };
                    const hasCoords = parsed.latitude !== 0 || parsed.longitude !== 0;
                    const prevLat = Number(updated.gps?.latitude) || 0;
                    const prevLon = Number(updated.gps?.longitude) || 0;
                    const effectiveLat = hasCoords ? parsed.latitude : prevLat;
                    const effectiveLon = hasCoords ? parsed.longitude : prevLon;
                    updated.status = 'online';
                    updated.lastSeen = now;
                    updated.rtc = now;
                    updated.motionState = parsed.speed > 1.5 ? 'moving' : 'stationary';
                    if (updated.accelerometer) {
                        updated.accelerometer.motion = parsed.speed > 1.5;
                    }
                    updated.gps = {
                        ...(updated.gps || {}),
                        status: parsed.isFixed ? 'FIXED' : 'SEARCHING',
                        isFixed: parsed.isFixed,
                        latitude: effectiveLat,
                        longitude: effectiveLon,
                        altitudeM: parsed.altitude || updated.gps?.altitudeM || 0,
                        speedKmph: parsed.isFixed ? parsed.speed : (updated.gps?.speedKmph ?? parsed.speed),
                        headingDeg: parsed.heading !== 0 ? parsed.heading : (updated.gps?.headingDeg ?? 0),
                        satellites: parsed.satellites,
                        hdop: parsed.hdop,
                        accuracyM: parseFloat(Math.max(1.5, parsed.hdop * 2.5).toFixed(1)),
                        fixType: parsed.fixType,
                        lastFix: parsed.isFixed ? now : (updated.gps?.lastFix || now),
                        location: effectiveLat !== 0 || effectiveLon !== 0
                            ? `${effectiveLat.toFixed(5)}, ${effectiveLon.toFixed(5)}`
                            : 'Searching Satellites',
                        rawNmea: parsed.rawNmea,
                        sourceTopic: topic,
                    };
                    console.log(`[MQTT NMEA] ${imei} (${topic}): Lat=${effectiveLat}, Lon=${effectiveLon}, Sats=${parsed.satellites}, Fixed=${parsed.isFixed}`);
                    db.prepare(`
            INSERT INTO devices (deviceId, deviceName, status, lastSeen, data, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(deviceId) DO UPDATE SET
              status = excluded.status,
              lastSeen = excluded.lastSeen,
              data = excluded.data,
              updatedAt = excluded.updatedAt
          `).run(imei, updated.deviceName, 'online', now, JSON.stringify(updated), now);
                    if (hasCoords) {
                        db.prepare(`
              INSERT INTO device_history 
              (deviceId, latitude, longitude, altitude, speed, heading, accuracy, satellites,
               batteryPercentage, batteryVoltage, signalQuality, rssi, timestamp)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(imei, parsed.latitude, parsed.longitude, parsed.altitude, parsed.speed, parsed.heading, updated.gps.accuracyM || 3.0, parsed.satellites, updated.power?.batteryPercentage || 100, updated.power?.batteryVoltage || 4.2, updated.cellular?.signalQuality || 4, updated.cellular?.rssi || 25, now);
                    }
                    if (broadcastFn) {
                        broadcastFn('device_update', {
                            deviceId: imei,
                            data: updated,
                            timestamp: now,
                        });
                    }
                }
            }
            catch (err) {
                console.error('[MQTT] NMEA error:', err.message);
            }
        }
    }
    catch (err) {
        console.error('[MQTT] Message error:', err);
    }
}
function seedBaselineDevice() {
    try {
        const db = (0, database_1.getDb)();
        // Remove stale demo and soundbox devices
        try {
            db.prepare("DELETE FROM devices WHERE deviceId LIKE '86750908%'").run();
            db.prepare("DELETE FROM device_history WHERE deviceId LIKE '86750908%'").run();
        }
        catch { }
        const imei = '861185084122719';
        const now = '2026-11-23T10:32:44Z';
        const samplePayload = {
            device: {
                imei,
                model_id: 'GW1NS-4',
                serial_no: '',
                app_v: 'WMZ_DEV_1.0.2',
                sdk_v: 'WM_SDK_C_261008',
                hw_v: 'Z636_V1',
                boot_reason: 'power-off charging',
                uptime_sec: 389,
            },
            power: {
                bat_v: 4222,
                bat_lvl: 100,
                charging: 'Y',
                usb: 'Y',
                ext_power: 'Y',
                ext_power_v: '',
                low_battery: false,
            },
            cellular: {
                imsi: '404022437552332',
                operator: 'IND airtel',
                net_t: 'LTE',
                mcc: '404',
                mnc: '02',
                cell_id: '128026133',
                tac: '7911',
                rssi: 29,
                rsrp: 52,
                rsrq: 13,
                sinr: -4,
                signal: 'EXCELLENT',
                band: '3',
                ip4: '172.18.222.207',
                ip6: '254.128.0.0.0.0.0.0.0.0.0.0.20.235.208.251',
            },
            gps: {
                status: 'FIXED',
                latitude: 30.657035,
                longitude: 76.729596,
                altitude_m: 301.7,
                speed_kmph: 0,
                heading_deg: 183,
                satellites: 29,
                hdop: 0.6,
                accuracy_m: 2.9,
                fix_type: '3D',
                last_fix: '2026-11-23T10:32:44Z',
                location: '30.65704, 76.72960',
            },
            accelerometer: {
                status: 'OK',
                motion: false,
                x_g: -0.008,
                y_g: 0.008,
                z_g: -1.043,
                harsh_braking_count: 0,
                harsh_acceleration_count: 0,
                sharp_turn_count: 0,
                impact_count: 0,
                driving_score: '',
            },
            rtc: '2026-11-23T05:02:44.945Z',
        };
        const baseline = parseGpsMetrics(samplePayload, imei, now);
        baseline.status = 'offline';
        if (!db.prepare('SELECT * FROM devices WHERE deviceId = ?').get(imei)) {
            db.prepare(`
        INSERT INTO devices (deviceId, deviceName, status, lastSeen, data, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(imei, baseline.deviceName, 'offline', now, JSON.stringify(baseline), now);
        }
        // Seed historical tracker 861185084122693 only if not already present (never fake live online timestamp)
        const activeImei = '861185084122693';
        const activeSnapshotTime = '2026-12-11T06:04:20.958Z';
        const activePayload = {
            device: {
                imei: activeImei,
                model_id: 'GW1NS-4',
                serial_no: '',
                app_v: 'WMZ_DEV_1.0.2',
                sdk_v: 'WM_SDK_C_261008',
                hw_v: 'Z636_V1',
                boot_reason: 'power-off charging',
                uptime_sec: 120,
            },
            power: {
                bat_v: 4200,
                bat_lvl: 100,
                charging: 'Y',
                usb: 'Y',
                ext_power: 'Y',
                ext_power_v: '',
                low_battery: false,
            },
            cellular: {
                imsi: '404022437552332',
                operator: 'IND airtel',
                net_t: 'LTE',
                mcc: '404',
                mnc: '02',
                cell_id: '128026133',
                tac: '7911',
                rssi: 29,
                rsrp: 52,
                rsrq: 13,
                sinr: -4,
                signal: 'EXCELLENT',
                band: '3',
                ip4: '172.18.222.207',
                ip6: '',
            },
            gps: {
                status: 'FIXED',
                latitude: 30.65708,
                longitude: 76.72965,
                altitude_m: 302,
                speed_kmph: 0,
                heading_deg: 180,
                satellites: 21,
                hdop: 0.7,
                accuracy_m: 3.0,
                fix_type: '3D',
                last_fix: activeSnapshotTime,
                location: '30.65708, 76.72965',
            },
            accelerometer: {
                status: 'OK',
                motion: false,
                x_g: 0,
                y_g: 0,
                z_g: -1,
                harsh_braking_count: 0,
                harsh_acceleration_count: 0,
                sharp_turn_count: 0,
                impact_count: 0,
                driving_score: '',
            },
            rtc: activeSnapshotTime,
        };
        const activeTracker = parseGpsMetrics(activePayload, activeImei, activeSnapshotTime);
        activeTracker.status = 'offline';
        if (!db.prepare('SELECT * FROM devices WHERE deviceId = ?').get(activeImei)) {
            db.prepare(`
        INSERT INTO devices (deviceId, deviceName, status, lastSeen, data, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(activeImei, activeTracker.deviceName, 'offline', activeSnapshotTime, JSON.stringify(activeTracker), activeSnapshotTime);
        }
        console.log(`[MQTT] Seeded baseline GPS device ${imei} into database`);
        // Register NMEA tracker 861185084122941 if not already persisted from live MQTT
        const nmeaImei = '861185084122941';
        const seedUpdatedAt = new Date().toISOString();
        const existingNmea = db.prepare('SELECT * FROM devices WHERE deviceId = ?').get(nmeaImei);
        if (!existingNmea) {
            const nmeaTracker = {
                deviceId: nmeaImei,
                deviceName: `GW1NS-4 (${nmeaImei})`,
                status: 'offline',
                motionState: 'stationary',
                lastSeen: '',
                device: {
                    imei: nmeaImei,
                    modelId: 'GW1NS-4',
                    serialNumber: '',
                    appVersion: 'WMZ_DEV_1.0.2',
                    sdkVersion: 'WM_SDK_C_261008',
                    hardwareVersion: 'Z636_V1',
                    bootReason: 'nmea-uplink',
                    uptimeSec: 0,
                },
                power: {
                    batteryVoltage: 4.2,
                    batteryMv: 4200,
                    batteryPercentage: 100,
                    isCharging: false,
                    isUsbConnected: false,
                    isExternalPower: false,
                    extPowerVoltage: '',
                    isLowBattery: false,
                },
                cellular: {
                    operator: 'Cellular',
                    networkType: 'LTE',
                    rssi: 25,
                    rsrp: 0,
                    rsrq: 0,
                    sinr: 0,
                    signal: 'GOOD',
                    signalQuality: 4,
                    band: '3',
                    cellId: '',
                    tac: '',
                    mcc: '404',
                    mnc: '02',
                    imsi: '',
                    ip4: '',
                    ip6: '',
                },
                gps: {
                    status: 'AWAITING_NMEA',
                    isFixed: false,
                    latitude: 0,
                    longitude: 0,
                    altitudeM: 0,
                    speedKmph: 0,
                    headingDeg: 0,
                    satellites: 0,
                    hdop: 1.0,
                    accuracyM: 3.0,
                    fixType: 'NONE',
                    lastFix: '',
                    location: 'Awaiting NMEA packet',
                    sourceTopic: TOPIC_TARGET_GPS_NMEA,
                    rawNmea: '',
                },
                accelerometer: {
                    status: 'OK',
                    motion: false,
                    xG: 0,
                    yG: 0,
                    zG: -1.0,
                    harshBrakingCount: 0,
                    harshAccelerationCount: 0,
                    sharpTurnCount: 0,
                    impactCount: 0,
                    drivingScore: 100,
                },
                rtc: seedUpdatedAt,
            };
            db.prepare(`
        INSERT INTO devices (deviceId, deviceName, status, lastSeen, data, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(nmeaImei, nmeaTracker.deviceName, 'offline', '', JSON.stringify(nmeaTracker), seedUpdatedAt);
            console.log(`[MQTT] Registered NMEA tracker ${nmeaImei} on topic ${TOPIC_TARGET_GPS_NMEA}`);
        }
    }
    catch (err) {
        console.error('[MQTT] Seed error:', err);
    }
}
function initMqttService(broadcast) {
    broadcastFn = broadcast;
    seedBaselineDevice();
    if (mqttClient)
        return mqttClient;
    const clientId = `gps_dashboard_${Math.random().toString(16).substring(2, 10)}`;
    console.log(`[MQTT] Connecting to AWS IoT Core (${AWS_IOT_ENDPOINT}) Client ID: ${clientId}`);
    try {
        mqttClient = mqtt_1.default.connect(AWS_IOT_ENDPOINT, {
            clientId,
            ca: mqttCerts_1.MQTT_CA,
            cert: mqttCerts_1.MQTT_CERT,
            key: mqttCerts_1.MQTT_KEY,
            rejectUnauthorized: true,
            protocol: 'mqtts',
            keepalive: 60,
            reconnectPeriod: 5000,
            clean: true,
        });
        mqttClient.on('connect', () => {
            console.log(`[MQTT] Connected successfully to AWS IoT Core broker!`);
            const topicsToSubscribe = [
                TOPIC_SOUNDBOX_METRICS,
                TOPIC_TARGET_METRICS,
                TOPIC_SOUNDBOX_ACK,
                TOPIC_SOUNDBOX_OTA_ACK,
                'soundbox_dev/+/command/ack',
                'soundbox_dev/+/status',
                'soundbox_dev/+/response',
                TOPIC_WEGW_ACK,
                TOPIC_WEGW_OTA_ACK,
                'wegw/+/status',
                TOPIC_LEGACY_GPS_UPLINK,
                TOPIC_TARGET_GPS_NMEA,
                TOPIC_ROOT_ACK,
                TOPIC_PLUS_ACK,
                '+/+/ack',
            ];
            topicsToSubscribe.forEach((t) => {
                mqttClient?.subscribe(t, { qos: 1 }, (err) => {
                    if (err) {
                        console.warn(`[MQTT] Could not subscribe to ${t}:`, err.message);
                    }
                    else {
                        console.log(`[MQTT] Subscribed to ${t}`);
                    }
                });
            });
        });
        mqttClient.on('message', (topic, payload) => {
            handleMqttMessage(topic, payload);
        });
        mqttClient.on('error', (err) => {
            console.error('[MQTT] Connection error:', err.message);
        });
    }
    catch (err) {
        console.error('[MQTT] Initialization error:', err);
    }
    return mqttClient;
}
async function publishOtaPayload(imei, otaPayload) {
    const jsonStr = typeof otaPayload === 'string' ? otaPayload : JSON.stringify(otaPayload);
    // Ensure client is connected, or wait up to 5s if momentarily reconnecting
    if (!mqttClient || !mqttClient.connected) {
        console.log(`[MQTT] Waiting for broker connection before publishing OTA to ${imei}...`);
        await new Promise((resolve) => {
            if (mqttClient && mqttClient.connected)
                return resolve();
            const timer = setTimeout(() => resolve(), 5000);
            mqttClient?.once('connect', () => {
                clearTimeout(timer);
                resolve();
            });
        });
    }
    if (!mqttClient || !mqttClient.connected) {
        console.warn(`[MQTT] Cannot dispatch OTA: broker not connected after wait`);
        return false;
    }
    const topics = [
        `${TOPIC_SOUNDBOX_CMD_PREFIX}${imei}/command`,
        `${TOPIC_SOUNDBOX_CMD_PREFIX}${imei}/ota`,
        `wegw/${imei}/ota`,
    ];
    let anySuccess = false;
    for (const t of topics) {
        try {
            await new Promise((res) => {
                mqttClient.publish(t, jsonStr, { qos: 1, retain: false }, (err) => {
                    if (!err) {
                        anySuccess = true;
                        console.log(`[MQTT OTA] Successfully dispatched to ${t}: ${jsonStr}`);
                    }
                    else {
                        console.warn(`[MQTT OTA] Publish to ${t} warning:`, err.message);
                    }
                    res();
                });
            });
        }
        catch { }
    }
    return anySuccess;
}
async function publishLedCommand(imei, led, state, durationS = 0) {
    const id = `cmd_${Date.now()}`;
    const obj = { id, cmd: 'led', led, state };
    if (durationS > 0)
        obj.duration_s = durationS;
    return publishCommand(imei, JSON.stringify(obj));
}
async function publishStatusCommand(imei) {
    const id = `cmd_${Date.now()}`;
    return publishCommand(imei, JSON.stringify({ id, cmd: 'status' }));
}
async function publishCommand(imei, jsonPayload) {
    return new Promise((resolve) => {
        if (!mqttClient || !mqttClient.connected) {
            resolve(false);
            return;
        }
        const topic = `${TOPIC_SOUNDBOX_CMD_PREFIX}${imei}/command`;
        mqttClient.publish(topic, jsonPayload, { qos: 1, retain: false }, (err) => {
            if (err) {
                console.error(`[MQTT] Failed to publish command:`, err);
                resolve(false);
            }
            else {
                console.log(`[MQTT] Command sent to ${topic}: ${jsonPayload}`);
                resolve(true);
            }
        });
    });
}
function getMqttStatus() {
    return {
        connected: Boolean(mqttClient && mqttClient.connected),
        endpoint: AWS_IOT_ENDPOINT,
        topic: TOPIC_SOUNDBOX_METRICS,
        nmeaTopic: TOPIC_TARGET_GPS_NMEA,
    };
}
