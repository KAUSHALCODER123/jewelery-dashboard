# Puts a file on the Windows clipboard as a real drop list (CF_HDROP) — the thing
# WhatsApp, Explorer and every other app reads when the user presses Ctrl+V.
#
# Node cannot do this on its own, and neither can a helper that sets the list and
# exits: the block belongs to the process that created it, so it comes back empty
# the moment that process dies. The app therefore keeps this script running for as
# long as it is open and hands it one absolute path per line on stdin. It prints
# READY when it is listening, then one line per request, in order.
#
# The C# is compiled in at start-up because that is the only way to reach
# user32/kernel32 from stock Windows PowerShell. It stays on the C# 5 compiler
# that ships with Windows PowerShell 5.1, so: no `!`, no string interpolation.

$ErrorActionPreference = 'Stop'

Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class ClipFileDrop
{
    [DllImport("user32.dll", SetLastError = true)] static extern bool OpenClipboard(IntPtr owner);
    [DllImport("user32.dll", SetLastError = true)] static extern bool CloseClipboard();
    [DllImport("user32.dll", SetLastError = true)] static extern bool EmptyClipboard();
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetClipboardData(uint format, IntPtr mem);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GlobalLock(IntPtr mem);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GlobalUnlock(IntPtr mem);

    const uint GMEM_MOVEABLE = 0x0002;
    const uint CF_HDROP = 0x000F;
    const int HEADER = 20;   // DROPFILES: pFiles(4) + pt(8) + fNC(4) + fWide(4)
    const int RETRIES = 15;

    public static string Set(string[] files)
    {
        var list = new StringBuilder();
        foreach (string f in files) { list.Append(f); list.Append('\0'); }
        list.Append('\0');
        byte[] paths = Encoding.Unicode.GetBytes(list.ToString());

        int size = HEADER + paths.Length;
        IntPtr mem = GlobalAlloc(GMEM_MOVEABLE, (UIntPtr)size);
        if (mem == IntPtr.Zero) return "Could not allocate clipboard memory";

        IntPtr p = GlobalLock(mem);
        for (int i = 0; i < size; i++) Marshal.WriteByte(p, i, 0);
        Marshal.WriteInt32(p, 0, HEADER);            // the file list starts right after the header
        Marshal.WriteInt32(p, 16, 1);                // fWide: paths below are UTF-16, not ANSI
        Marshal.Copy(paths, 0, new IntPtr(p.ToInt64() + HEADER), paths.Length);
        GlobalUnlock(mem);

        // Another app can be holding the clipboard open for a moment. Retry briefly
        // rather than losing the bill because the shopkeeper was mid-copy.
        int opened = 0;
        for (; ; )
        {
            if (OpenClipboard(IntPtr.Zero)) break;
            if (opened >= RETRIES) return "The clipboard is held by another app";
            opened++;
            System.Threading.Thread.Sleep(60);
        }

        EmptyClipboard();
        IntPtr put = SetClipboardData(CF_HDROP, mem);
        CloseClipboard();
        if (put == IntPtr.Zero) return "Windows refused the clipboard file";
        return "OK";
    }
}
'@

[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if ($line -eq '') { continue }
    if ($line -eq 'QUIT') { break }
    try {
        $reply = [ClipFileDrop]::Set(@($line -split "`n"))
    } catch {
        $reply = "Failed: " + $_.Exception.Message
    }
    [Console]::Out.WriteLine($reply)
    [Console]::Out.Flush()
}
