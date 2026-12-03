param(
    [Parameter(Mandatory = $true)][string]$BytesPath,
    [Parameter(Mandatory = $true)][string]$PrinterName
)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class RawPrinterHelper {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DocInfo {
        public string Name;
        public string OutputFile;
        public string DataType;
    }

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool OpenPrinter(string name, out IntPtr printer, IntPtr defaults);
    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int StartDocPrinter(IntPtr printer, int level, ref DocInfo doc);
    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool StartPagePrinter(IntPtr printer);
    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool WritePrinter(IntPtr printer, byte[] bytes, int count, out int written);
    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool EndPagePrinter(IntPtr printer);
    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool EndDocPrinter(IntPtr printer);
    [DllImport("winspool.drv")]
    private static extern bool AbortPrinter(IntPtr printer);
    [DllImport("winspool.drv")]
    private static extern bool ClosePrinter(IntPtr printer);

    private static void Check(bool ok) {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    public static void Send(string name, byte[] bytes) {
        IntPtr printer;
        Check(OpenPrinter(name, out printer, IntPtr.Zero));
        try {
            var doc = new DocInfo { Name = "Parivar Jewellery Tags", DataType = "RAW" };
            Check(StartDocPrinter(printer, 1, ref doc) != 0);
            try {
                Check(StartPagePrinter(printer));
                int written;
                Check(WritePrinter(printer, bytes, bytes.Length, out written));
                if (written != bytes.Length) throw new System.IO.IOException("Incomplete print job");
                Check(EndPagePrinter(printer));
                Check(EndDocPrinter(printer));
            } catch {
                AbortPrinter(printer);
                throw;
            }
        } finally {
            ClosePrinter(printer);
        }
    }
}
'@

[RawPrinterHelper]::Send($PrinterName, [System.IO.File]::ReadAllBytes($BytesPath))
