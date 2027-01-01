// A single mono logical bitstream. Only complete packets and bounded OpusTags.
function checksum(buf, start, end) {
  let crc = 0;
  for (let i = start; i < end; i++) {
    if (i < start+22 || i >= start+26) crc ^= buf[i] << 24;
    for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ ((crc & 0x80000000) ? 0x04c11db7 : 0);
  }
  return crc >>> 0;
}
function sampleCount(packet) {
  if (!packet.length || packet.length > 1275) return 0;
  const config = packet[0] >>> 3;
  const frame = config < 12 ? [480,960,1920,2880][config % 4] :
    config < 16 ? [480,960][config % 2] : [120,240,480,960][config % 4];
  const count = [1,2,2,packet[1] & 63][packet[0] & 3];
  return frame * count <= 5760 ? frame * count : 0;
}
export function opusDurationMs(buf) {
  let serial, skip, index = 0, decoded = 0, last = 0;
  for (let offset = 0; offset + 27 <= buf.length;) {
    if (buf.toString("ascii",offset,offset+4) !== "OggS" || buf[offset+4] !== 0 ||
        buf.readUInt32LE(offset+18) !== index) return null;
    const stream = buf.readUInt32LE(offset+14);
    const flags = buf[offset+5];
    const granule = Number(buf.readBigInt64LE(offset+6));
    if (index === 0) serial = stream;
    if (serial !== stream || (index === 0 ? flags !== 2 : ![0,4].includes(flags)) ||
        granule < last || !Number.isSafeInteger(granule)) return null;
    const data = offset+27+buf[offset+26];
    if (data > buf.length || !buf[offset+26] || buf[data-1] === 255) return null;
    let pos = data, packet = pos, packets = 0;
    for (let i = offset+27; i < data; i++) {
      pos += buf[i];
      if (pos > buf.length) return null;
      if (buf[i] === 255) continue;
      const bytes = buf.subarray(packet,pos);
      if (index === 0) {
        if (bytes.length !== 19 || bytes.toString("latin1",0,8) !== "OpusHead" ||
            bytes[8] !== 1 || bytes[9] !== 1 || bytes[18] !== 0) return null;
        skip = bytes.readUInt16LE(10);
        if (skip > 3840) return null;
      } else if (index === 1) {
        if (bytes.length < 16 || bytes.length > 16384 || bytes.toString("latin1",0,8) !== "OpusTags") return null;
      } else {
        const count = sampleCount(bytes);
        if (!count) return null;
        decoded += count;
      }
      packet = pos;
      packets++;
    }
    if ((index < 2 && packets !== 1) || checksum(buf,offset,pos) !== buf.readUInt32LE(offset+22) || granule > decoded) return null;
    if (flags === 4) return index >= 2 && pos === buf.length && granule > skip && decoded-granule < 5760 ? (granule-skip)/48 : null;
    if (granule !== decoded) return null;
    offset = pos;
    last = granule;
    index++;
  }
  return null;
}
