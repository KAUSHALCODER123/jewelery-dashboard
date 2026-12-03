param(
    [Parameter(Mandatory = $true)][string]$BytesPath,
    [Parameter(Mandatory = $true)][string]$PrinterNamePath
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
    private static extern uint StartDocPrinter(IntPtr printer, uint level, ref DocInfo doc);
    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool StartPagePrinter(IntPtr printer);
    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool WritePrinter(IntPtr printer, byte[] bytes, uint count, out uint written);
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
                uint count = (uint)bytes.Length;
                uint written;
                Check(WritePrinter(printer, bytes, count, out written));
                if (written != count) throw new System.IO.IOException("Incomplete print job");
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

$printerName = [System.IO.File]::ReadAllText($PrinterNamePath, [System.Text.Encoding]::UTF8)
[RawPrinterHelper]::Send($printerName, [System.IO.File]::ReadAllBytes($BytesPath))
