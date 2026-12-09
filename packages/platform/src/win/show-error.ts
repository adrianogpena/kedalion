import { FFIType, dlopen, ptr } from "bun:ffi";

const MB_OK_ICONERROR = 0x10;

export function messageBox(title: string, message: string): void {
  const user = dlopen("user32.dll", {
    MessageBoxW: { args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  });
  try {
    const text = Buffer.from(`${message}\0`, "utf16le");
    const caption = Buffer.from(`${title}\0`, "utf16le");
    user.symbols.MessageBoxW(0n, ptr(text), ptr(caption), MB_OK_ICONERROR);
  } finally {
    user.close();
  }
}
