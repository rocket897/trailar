// Forward/backward Lucas-Kanade for GroundPlaneVIO's 160×120 camera frames.
#![no_std]

const WIDTH: usize = 160;
const HEIGHT: usize = 120;
type Image = [f32; WIDTH * HEIGHT];

// Each tracker owns its own single-threaded Wasm instance. JS fills the inactive
// frame directly and swaps views between updates. No allocator or memory growth.
#[no_mangle]
pub static mut FRAMES: [Image; 2] = [[0.0; WIDTH * HEIGHT]; 2];
#[no_mangle]
pub static mut RESULT: [f64; 2] = [0.0; 2];

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[inline]
fn inside(x: f64, y: f64) -> bool {
    x >= 5.0 && x < (WIDTH - 5) as f64 && y >= 5.0 && y < (HEIGHT - 5) as f64
}

// All pixels in a patch have the same fractional displacement.
#[inline]
fn samples<const N: usize>(image: &Image, x: f64, y: f64) -> [[f64; N]; N] {
    let x0 = x as usize;
    let y0 = y as usize;
    let fx = x - x0 as f64;
    let fy = y - y0 as f64;
    let start = (y0 - N / 2) * WIDTH + x0 - N / 2;
    let mut patch = [[0.0; N]; N];
    for (row, line) in patch.iter_mut().enumerate() {
        let i = start + row * WIDTH;
        let pixels = &image[i..i + WIDTH + N + 1];
        for (j, v) in line.iter_mut().enumerate() {
            let a = pixels[j] as f64;
            let b = pixels[j + 1] as f64;
            let c = pixels[j + WIDTH] as f64;
            let d = pixels[j + WIDTH + 1] as f64;
            *v = a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
        }
    }
    patch
}

fn track(a: &Image, b: &Image, px: f64, py: f64, gx: f64, gy: f64) -> Option<(f64, f64)> {
    if !inside(px, py) {
        return None;
    }
    // The extra one-pixel border supplies both central differences. Match
    // the JS Float32 template/gradient storage and double-precision sums.
    let patch = samples::<9>(a, px, py);
    let mut template = [[(0.0f32, 0.0f32, 0.0f32); 7]; 7];
    let (mut gxx, mut gxy, mut gyy) = (0.0, 0.0, 0.0);
    for y in 0..7 {
        for x in 0..7 {
            let ix = (patch[y + 1][x + 2] - patch[y + 1][x]) * 0.5;
            let iy = (patch[y + 2][x + 1] - patch[y][x + 1]) * 0.5;
            template[y][x] = (patch[y + 1][x + 1] as f32, ix as f32, iy as f32);
            gxx += ix * ix;
            gxy += ix * iy;
            gyy += iy * iy;
        }
    }
    let det = gxx * gyy - gxy * gxy;
    if det < 800.0 {
        return None;
    }

    let (mut cx, mut cy) = (gx, gy);
    let mut err_sq = 0.0;
    for _ in 0..4 {
        if !inside(cx, cy) {
            return None;
        }
        let current = samples::<7>(b, cx, cy);
        let (mut bx, mut by) = (0.0, 0.0);
        err_sq = 0.0;
        for y in 0..7 {
            for x in 0..7 {
                let (v, ix, iy) = template[y][x];
                let diff = current[y][x] - v as f64;
                err_sq += diff * diff;
                bx += ix as f64 * diff;
                by += iy as f64 * diff;
            }
        }
        let dx = -(gyy * bx - gxy * by) / det;
        let dy = -(gxx * by - gxy * bx) / det;
        cx += dx;
        cy += dy;
        if dx * dx + dy * dy < 0.0025 {
            break;
        }
    }
    let dx = cx - gx;
    let dy = cy - gy;
    if err_sq <= 49.0 * 26.0 * 26.0 && dx * dx + dy * dy <= 100.0 {
        Some((cx, cy))
    } else {
        None
    }
}

#[no_mangle]
pub extern "C" fn track_pair(prev: usize, x: f64, y: f64, gx: f64, gy: f64) -> bool {
    // SAFETY: no imports, callbacks or shared memory. JS cannot mutate FRAMES
    // or read RESULT during this synchronous call.
    let frames = unsafe { &*(&raw const FRAMES) };
    let (a, b) = (&frames[prev], &frames[1 - prev]);
    let Some((nx, ny)) = track(a, b, x, y, gx, gy) else {
        return false;
    };
    let Some((bx, by)) = track(b, a, nx, ny, x, y) else {
        return false;
    };
    if (bx - x) * (bx - x) + (by - y) * (by - y) > 0.9 * 0.9 {
        return false;
    }
    unsafe { RESULT = [nx, ny] };
    true
}
