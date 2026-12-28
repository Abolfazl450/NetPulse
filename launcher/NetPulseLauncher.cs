using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
        string electron = Path.Combine(baseDir, "node_modules", "electron", "dist", "electron.exe");

        if (!File.Exists(electron))
        {
            MessageBox.Show(
                "فایل electron.exe پیدا نشد. پوشه‌ی برنامه را جابه‌جا نکنید و یک بار دستور npm install را اجرا کنید.",
                "NetPulse",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return;
        }

        var info = new ProcessStartInfo(electron)
        {
            WorkingDirectory = baseDir,
            Arguments = "\"" + baseDir + "\""
        };

        try
        {
            Process.Start(info);
        }
        catch (Exception error)
        {
            MessageBox.Show(
                "برنامه باز نشد: " + error.Message,
                "NetPulse",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
    }
}
