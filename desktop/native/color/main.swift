// boothsync-color: puts each cut of a video through its color table on the graphics chip, on the way from the ffmpeg that
// draws the picture to the one that encodes it. ffmpeg's own table filter is most of what a 4K save costs.
//
//   boothsync-color --size WxH --out yuv420p|yuv420p10|yuv422p10 [--box WxH+X+Y] [--over file] <frames>:<cube, or -> ...
//   boothsync-color --check        exits 0 when it can run on this Mac
//
// In: raw frames in 10 bits (yuv422p10 for that output, else yuv420p10), BT.709 in the usual range. Out: the same picture,
// colored, as ffmpeg's lut3d would have it (engine/tests/test_export_color_chip.py holds the two together).
// --box: the part of the frame the picture has; black around it, whatever the table does to black.
// --over: a watermark, as two raw frames in the input's format: itself laid over all zeros, then over all 1023s. How much of
// the picture shows through is the difference, so whatever drew it decides how it is laid.
//
// Exit codes: 0 done, 2 bad words or files, 3 the input ended early, 4 nobody reads the output, 5 the chip had trouble.
import Foundation
import Metal

func quit(_ code: Int32, _ why: String? = nil) -> Never {
    if let why { FileHandle.standardError.write(Data("boothsync-color: \(why.prefix(400))\n".utf8)) }
    exit(code)
}

let shader = """
#include <metal_stdlib>
using namespace metal;

struct Job { uint w, h, n, tall, deep, mark, bx, by, bw, bh; };  // tall: rows of brightness for each row of color; deep: 10 bits out
constant float3 K = float3(0.2126, 0.7152, 0.0722);

// the picture's box as RGB, through the table (four corners of a cell, as ffmpeg's tetrahedral reading)
kernel void color(device const ushort* in [[buffer(0)]], device const packed_float3* lut [[buffer(1)]], constant Job& p [[buffer(2)]],
                  texture2d<half, access::write> out [[texture(0)]], uint2 at [[thread_position_in_grid]]) {
    uint2 g = at + uint2(p.bx, p.by);
    uint cw = p.w / 2, ch = p.h / p.tall;
    device const ushort* U = in + p.w * p.h;
    device const ushort* V = U + cw * ch;
    float y = (float(in[g.y * p.w + g.x]) / 4.0 - 16.0) / 219.0;
    // color sits on the left column, and between two rows when it has half of them
    float cx = float(g.x) * 0.5, cy = p.tall == 2 ? (float(g.y) - 0.5) * 0.5 : float(g.y);
    int x0 = int(floor(cx)), y0 = int(floor(cy));
    float fx = cx - x0, fy = cy - y0;
    int l = p.bx / 2, r = (p.bx + p.bw) / 2 - 1, t = p.by / p.tall, b = (p.by + p.bh) / p.tall - 1;
    int xa = clamp(x0, l, r), xb = clamp(x0 + 1, l, r), ya = clamp(y0, t, b) * int(cw), yb = clamp(y0 + 1, t, b) * int(cw);
    float4 wt = float4((1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy);
    float u = (dot(wt, float4(U[ya + xa], U[ya + xb], U[yb + xa], U[yb + xb])) / 4.0 - 128.0) / 224.0;
    float v = (dot(wt, float4(V[ya + xa], V[ya + xb], V[yb + xa], V[yb + xb])) / 4.0 - 128.0) / 224.0;
    float3 c = clamp(float3(y + 1.5748 * v, y - 0.187324 * u - 0.468124 * v, y + 1.8556 * u), 0.0, 1.0);

    uint n = p.n;
    float3 q = c * float(n - 1);
    uint3 lo = uint3(q), hi = min(lo + 1, n - 1);
    float3 d = q - float3(lo);
    #define T(r, g, b) float3(lut[(r) + n * ((g) + n * (b))])
    float3 c0 = T(lo.x, lo.y, lo.z), c1 = T(hi.x, hi.y, hi.z);
    if (d.x > d.y) {
        if (d.y > d.z) c = (1 - d.x) * c0 + (d.x - d.y) * T(hi.x, lo.y, lo.z) + (d.y - d.z) * T(hi.x, hi.y, lo.z) + d.z * c1;
        else if (d.x > d.z) c = (1 - d.x) * c0 + (d.x - d.z) * T(hi.x, lo.y, lo.z) + (d.z - d.y) * T(hi.x, lo.y, hi.z) + d.y * c1;
        else c = (1 - d.z) * c0 + (d.z - d.x) * T(lo.x, lo.y, hi.z) + (d.x - d.y) * T(hi.x, lo.y, hi.z) + d.y * c1;
    } else {
        if (d.z > d.y) c = (1 - d.z) * c0 + (d.z - d.y) * T(lo.x, lo.y, hi.z) + (d.y - d.x) * T(lo.x, hi.y, hi.z) + d.x * c1;
        else if (d.z > d.x) c = (1 - d.y) * c0 + (d.y - d.z) * T(lo.x, hi.y, lo.z) + (d.z - d.x) * T(lo.x, hi.y, hi.z) + d.x * c1;
        else c = (1 - d.y) * c0 + (d.y - d.x) * T(lo.x, hi.y, lo.z) + (d.x - d.z) * T(hi.x, hi.y, lo.z) + d.z * c1;
    }
    out.write(half4(half3(clamp(c, 0.0, 1.0)), 1), g);
}

// 10 bits to 8 without steps in a dark wall: ffmpeg's own pattern (libswscale, dither_8x8_128)
constant uchar D[64] = { 36,68,60,92,34,66,58,90, 100,4,124,28,98,2,122,26, 52,84,44,76,50,82,42,74, 116,20,108,12,114,18,106,10,
                         32,64,56,88,38,70,62,94, 96,0,120,24,102,6,126,30, 48,80,40,72,54,86,46,78, 112,16,104,8,118,22,110,14 };

static void put(device uchar* o, constant Job& p, device const ushort* over, uint i, uint x, uint y, float v) {
    if (p.mark) { float a = over[i], b = over[i + p.w * p.h + 2 * (p.w / 2) * (p.h / p.tall)]; v = a + v * (b - a) / 1023.0; }
    if (p.deep) ((device ushort*)o)[i] = ushort(clamp(v, 0.0, 1023.0) + 0.5);
    else o[i] = uchar(clamp(v / 4.0 + float(D[(y & 7) * 8 + (x & 7)]) / 128.0, 0.0, 255.0));
}

// one step of color and the brightness that goes with it, from the RGB picture, or from the input as it is
kernel void pack(device const ushort* in [[buffer(0)]], device uchar* out [[buffer(1)]], constant Job& p [[buffer(2)]],
                 device const ushort* over [[buffer(3)]], texture2d<half, access::read> t [[texture(0)]], uint2 g [[thread_position_in_grid]]) {
    uint2 b = uint2(g.x * 2, g.y * p.tall);
    uint cw = p.w / 2, ch = p.h / p.tall, iu = p.w * p.h + g.y * cw + g.x, iv = iu + cw * ch;
    bool black = b.x < p.bx || b.y < p.by || b.x >= p.bx + p.bw || b.y >= p.by + p.bh;
    float3 s = 0;
    for (uint j = 0; j < p.tall; j++) {
        for (uint i = 0; i < 2; i++) {
            uint2 at = b + uint2(i, j);
            uint k = at.y * p.w + at.x;
            float y = 64.0;
            if (!black) y = p.n ? 64.0 + 876.0 * dot(float3(t.read(at).rgb), K) : float(in[k]);
            put(out, p, over, k, at.x, at.y, y);
        }
        if (p.n && !black) {
            uint l = b.x == p.bx ? b.x : b.x - 1;
            s += float3(t.read(uint2(l, b.y + j)).rgb) + 2 * float3(t.read(uint2(b.x, b.y + j)).rgb) + float3(t.read(uint2(b.x + 1, b.y + j)).rgb);
        }
    }
    float u = 512.0, v = 512.0;
    if (!black && p.n) {
        s /= 4.0 * p.tall;
        float y = dot(s, K);
        u += 896.0 * (s.b - y) / 1.8556;
        v += 896.0 * (s.r - y) / 1.5748;
    } else if (!black) { u = in[iu]; v = in[iv]; }
    put(out, p, over, iu, g.x, g.y, u);
    put(out, p, over, iv, g.x + 3, g.y, v);
}
"""

struct Job { var w, h, n, tall, deep, mark, bx, by, bw, bh: UInt32 }

struct Table {
    let buffer: MTLBuffer, points: Int
}

final class Chip {
    let device: MTLDevice, queue: MTLCommandQueue, color, pack: MTLComputePipelineState, none: MTLBuffer

    init() {
        guard let d = MTLCreateSystemDefaultDevice(), let q = d.makeCommandQueue(), let empty = d.makeBuffer(length: 16) else { quit(5, "no graphics chip") }
        do {
            let lib = try d.makeLibrary(source: shader, options: nil)
            guard let c = lib.makeFunction(name: "color"), let p = lib.makeFunction(name: "pack") else { quit(5, "its program is missing") }
            (device, queue, none) = (d, q, empty)
            color = try d.makeComputePipelineState(function: c)
            pack = try d.makeComputePipelineState(function: p)
        } catch { quit(5, "\(error)") }
    }

    func buffer(_ length: Int) -> MTLBuffer {
        guard let b = device.makeBuffer(length: length) else { quit(5, "not enough memory") }
        return b
    }

    func texture(_ w: Int, _ h: Int) -> MTLTexture {
        let d = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba16Float, width: w, height: h, mipmapped: false)
        d.usage = [.shaderRead, .shaderWrite]
        d.storageMode = .private
        guard let t = device.makeTexture(descriptor: d) else { quit(5, "not enough memory") }
        return t
    }

    /// One frame, started; it is done when the answer says so.
    func draw(_ job: Job, _ table: Table?, over: MTLBuffer?, from: MTLBuffer, to: MTLBuffer, by: MTLTexture) -> MTLCommandBuffer {
        var j = job
        j.n = UInt32(table?.points ?? 0)
        guard let cb = queue.makeCommandBuffer(), let e = cb.makeComputeCommandEncoder() else { quit(5, "it takes no more work") }
        let group = MTLSize(width: 32, height: 16, depth: 1)
        e.setBuffer(from, offset: 0, index: 0)
        e.setBytes(&j, length: MemoryLayout<Job>.stride, index: 2)
        e.setTexture(by, index: 0)
        if let table {
            e.setComputePipelineState(color)
            e.setBuffer(table.buffer, offset: 0, index: 1)
            e.dispatchThreads(MTLSize(width: Int(j.bw), height: Int(j.bh), depth: 1), threadsPerThreadgroup: group)
        }
        e.setComputePipelineState(pack)
        e.setBuffer(to, offset: 0, index: 1)
        e.setBuffer(over ?? none, offset: 0, index: 3)
        e.dispatchThreads(MTLSize(width: Int(j.w / 2), height: Int(j.h / j.tall), depth: 1), threadsPerThreadgroup: group)
        e.endEncoding()
        cb.commit()
        return cb
    }

    func table(_ values: [Float], _ n: Int) -> Table {
        let b = buffer(values.count * 4)
        b.contents().copyMemory(from: values, byteCount: values.count * 4)
        return Table(buffer: b, points: n)
    }
}

/// A .cube's points. Read by hand: a 65-point table is 275,000 lines, and there are up to six for each run.
func cube(_ path: String) -> ([Float], Int) {
    guard var text = FileManager.default.contents(atPath: path) else { quit(2, "can't read \(path)") }
    text.append(0)
    var n = 0
    var out: [Float] = []
    text.withUnsafeBytes { raw in
        var p = raw.bindMemory(to: CChar.self).baseAddress!
        while p.pointee != 0 {
            while p.pointee == 32 || p.pointee == 9 { p += 1 }
            let c = p.pointee
            if strncmp(p, "LUT_3D_SIZE", 11) == 0 {
                n = Int(strtol(p + 11, nil, 10))
                if n < 2 || n > 256 { quit(2, "\(path) isn't a table") }
                out.reserveCapacity(n * n * n * 3)
            } else if (c >= 48 && c <= 57) || c == 45 || c == 46 || c == 43 {
                for _ in 0..<3 {
                    var end: UnsafeMutablePointer<CChar>?
                    out.append(strtof(p, &end))
                    if let end { p = UnsafePointer(end) }
                }
            }
            while p.pointee != 0 && p.pointee != 10 { p += 1 }
            if p.pointee == 10 { p += 1 }
        }
    }
    if n == 0 || out.count != n * n * n * 3 { quit(2, "\(path) isn't a whole table") }
    return (out, n)
}

/// Fills `p` from the standard input; false when it ended before.
func fill(_ p: UnsafeMutableRawPointer, _ count: Int) -> Bool {
    var at = 0
    while at < count {
        let got = read(0, p + at, count - at)
        if got < 0 && errno == EINTR { continue }
        if got <= 0 { return false }
        at += got
    }
    return true
}

func send(_ p: UnsafeRawPointer, _ count: Int) -> Bool {
    var at = 0
    while at < count {
        let put = write(1, p + at, count - at)
        if put < 0 && errno == EINTR { continue }
        if put <= 0 { return false }
        at += put
    }
    return true
}

/// A small gray picture through a table that changes nothing: the whole way works here.
func check() -> Never {
    let chip = Chip(), w = 64, h = 32
    let from = chip.buffer(w * h * 3), to = chip.buffer(w * h * 3 / 2)
    let px = from.contents().bindMemory(to: UInt16.self, capacity: w * h * 3 / 2)
    for i in 0..<(w * h * 3 / 2) { px[i] = i < w * h ? 500 : 512 }
    let same: [Float] = (0..<8).flatMap { i in [Float(i & 1), Float((i >> 1) & 1), Float(i >> 2)] }
    let job = Job(w: UInt32(w), h: UInt32(h), n: 0, tall: 2, deep: 0, mark: 0, bx: 0, by: 0, bw: UInt32(w), bh: UInt32(h))
    let cb = chip.draw(job, chip.table(same, 2), over: nil, from: from, to: to, by: chip.texture(w, h))
    cb.waitUntilCompleted()
    let got = to.contents().bindMemory(to: UInt8.self, capacity: w * h * 3 / 2)
    let fine = cb.status == .completed && (0..<(w * h * 3 / 2)).allSatisfy { abs(Int(got[$0]) - ($0 < w * h ? 125 : 128)) <= 1 }
    quit(fine ? 0 : 5, fine ? nil : "it drew the wrong picture")
}

func numbers(_ s: String, _ count: Int) -> [Int]? {
    let v = s.split(whereSeparator: { $0 == "x" || $0 == "+" }).map { Int($0) ?? -1 }
    return v.count == count && v.allSatisfy { $0 >= 0 && $0 <= 16384 } ? v : nil
}

func save(_ words: [String]) -> Never {
    var size: [Int]?, box: [Int]?, pix = "", overFile: String?
    var runs: [(Int, String)] = []
    var i = 0
    while i < words.count {
        let w = words[i]
        if w.hasPrefix("--") {
            guard i + 1 < words.count else { quit(2, "\(w) needs a value") }
            let v = words[i + 1]
            switch w {
            case "--size": size = numbers(v, 2)
            case "--box": box = numbers(v, 4); if box == nil { quit(2, "a bad --box") }
            case "--out": pix = v
            case "--over": overFile = v
            default: quit(2, "what is \(w)?")
            }
            i += 2
            continue
        }
        guard let colon = w.firstIndex(of: ":"), let n = Int(w[..<colon]), n > 0 else { quit(2, "a bad run: \(w)") }
        runs.append((n, String(w[w.index(after: colon)...])))
        i += 1
    }
    guard let size, size[0] >= 2, size[1] >= 2, size[0] % 2 == 0, size[1] % 2 == 0 else { quit(2, "a bad --size") }
    guard ["yuv420p", "yuv420p10", "yuv422p10"].contains(pix) else { quit(2, "a bad --out") }
    guard !runs.isEmpty else { quit(2, "nothing to draw") }
    let (w, h) = (size[0], size[1]), tall = pix == "yuv422p10" ? 1 : 2, deep = pix != "yuv420p"
    let at = box ?? [w, h, 0, 0]
    guard at.allSatisfy({ $0 % 2 == 0 }), at[0] > 0, at[1] > 0, at[0] + at[2] <= w, at[1] + at[3] <= h else { quit(2, "a bad --box") }
    let samples = w * h + 2 * (w / 2) * (h / tall), IN = samples * 2, OUT = deep ? samples * 2 : samples

    let chip = Chip()
    var over: MTLBuffer?
    if let overFile {
        guard let d = FileManager.default.contents(atPath: overFile), d.count == IN * 2 else { quit(2, "can't read \(overFile)") }
        over = chip.buffer(d.count)
        d.withUnsafeBytes { over!.contents().copyMemory(from: $0.baseAddress!, byteCount: d.count) }
    }
    var tables: [String: Table] = [:]
    for (_, f) in runs where f != "-" && tables[f] == nil {
        let (v, n) = cube(f)
        tables[f] = chip.table(v, n)
    }
    let job = Job(w: UInt32(w), h: UInt32(h), n: 0, tall: UInt32(tall), deep: deep ? 1 : 0, mark: over == nil ? 0 : 1,
                  bx: UInt32(at[2]), by: UInt32(at[3]), bw: UInt32(at[0]), bh: UInt32(at[1]))

    // four frames on their way at once: one read, two drawn, one written
    let slots = 4
    let ins = (0..<slots).map { _ in chip.buffer(IN) }, outs = (0..<slots).map { _ in chip.buffer(OUT) }, between = (0..<slots).map { _ in chip.texture(w, h) }
    let free = DispatchSemaphore(value: slots), ready = DispatchSemaphore(value: 0), lock = NSLock()
    var line: [(MTLCommandBuffer, Int)?] = []
    func push(_ x: (MTLCommandBuffer, Int)?) {
        lock.lock()
        line.append(x)
        lock.unlock()
        ready.signal()
    }
    let writer = Thread {
        while true {
            ready.wait()
            lock.lock()
            let next = line.removeFirst()
            lock.unlock()
            guard let (cb, k) = next else { exit(0) }
            cb.waitUntilCompleted()
            if cb.status != .completed { quit(5, "\(cb.error.map { "\($0)" } ?? "a frame failed")") }
            if !send(outs[k].contents(), OUT) { exit(4) }
            free.signal()
        }
    }
    writer.start()
    var k = 0
    for (n, f) in runs {
        for _ in 0..<n {
            free.wait()
            if !fill(ins[k].contents(), IN) { exit(3) }
            autoreleasepool { push((chip.draw(job, tables[f], over: over, from: ins[k], to: outs[k], by: between[k]), k)) }
            k = (k + 1) % slots
        }
    }
    push(nil)
    while true { sleep(60) }  // the writer ends it
}

signal(SIGPIPE, SIG_IGN)
let words = Array(CommandLine.arguments.dropFirst())
if words == ["--check"] { check() }
save(words)
