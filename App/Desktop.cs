using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// Transparent 5px perimeter child ring (Win8+ WS_CHILD | WS_EX_LAYERED with alpha=1/255)
// Prevents WebView2 from swallowing 8-direction window edge & corner resize mouse events
// while keeping 100% unclipped DirectComposition rendering at 120fps.
class ResizeFrameRing : Control {
    Desktop host;
    public ResizeFrameRing(Desktop owner) {
        host = owner;
        TabStop = false;
    }
    protected override CreateParams CreateParams {
        get {
            var cp = base.CreateParams;
            cp.ExStyle |= 0x00080000; // WS_EX_LAYERED
            return cp;
        }
    }
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint crKey, byte bAlpha, uint dwFlags);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        try { SetLayeredWindowAttributes(Handle, 0, 1, 0x2); } catch {}
    }
    protected override void OnPaintBackground(PaintEventArgs e) {}
    protected override void OnPaint(PaintEventArgs e) {}
    protected override void WndProc(ref Message m) {
        if (m.Msg == 0x0020) { // WM_SETCURSOR
            int ht = host.HitResizeZone(host.PointToClient(Cursor.Position));
            if (ht >= 10 && ht <= 17) {
                Cursor cur = (ht == 13 || ht == 17) ? Cursors.SizeNWSE
                           : (ht == 14 || ht == 16) ? Cursors.SizeNESW
                           : (ht == 10 || ht == 11) ? Cursors.SizeWE
                           : Cursors.SizeNS;
                Cursor.Current = cur;
                m.Result = (IntPtr)1;
                return;
            }
        }
        if (m.Msg == 0x0201) { // WM_LBUTTONDOWN
            int ht = host.HitResizeZone(host.PointToClient(Cursor.Position));
            if (ht >= 10 && ht <= 17) {
                ReleaseCapture();
                SendMessage(host.Handle, 0x00A1 /* WM_NCLBUTTONDOWN */, (IntPtr)ht, IntPtr.Zero);
                m.Result = IntPtr.Zero;
                return;
            }
        }
        base.WndProc(ref m);
    }
}

partial class Desktop : Form {
    static string app = AppDomain.CurrentDomain.BaseDirectory;
    static bool testing = Environment.GetEnvironmentVariable("TEX_DESKTOP_TEST")=="1";
    static string data = Path.Combine(app,testing?"build\\test":"Data");
    static Desktop library;
    static readonly HashSet<string> changingProjects = new HashSet<string>();
    static Dictionary<string, Desktop> windows = new Dictionary<string,Desktop>();
    static JavaScriptSerializer json = new JavaScriptSerializer();
    static EventWaitHandle wake;
    static volatile bool shuttingDown = false;
    WebView2 view = new WebView2();
    ResizeFrameRing resizeRing;
    Process server;
    string id,origin,selected,paper;
    bool closing,approved,ready;
    bool maxHoleActive, maxBtnHover, maxBtnDown, lastZoomed;
    Rectangle maxBtnRect = Rectangle.Empty;

    string Folder {get { return id==null ? data : Path.Combine(paper,".tex-annotator"); }}
    string BoundsFile {get { return Path.Combine(Folder,"bounds.txt"); }}
    string LayoutFile {get { return Path.Combine(Folder,"layout.json"); }}

    // ---------- Win32 & DWM Native Interop ----------
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);
    [DllImport("user32.dll")] static extern IntPtr GetSystemMenu(IntPtr hWnd, bool bRevert);
    [DllImport("user32.dll")] static extern int TrackPopupMenu(IntPtr hMenu, uint uFlags, int x, int y, int nReserved, IntPtr hWnd, IntPtr prcRect);
    [DllImport("user32.dll")] static extern bool TrackMouseEvent(ref TRACKMOUSEEVENT lpEventTrack);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool bRedraw);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int x1, int y1, int x2, int y2);
    [DllImport("gdi32.dll")] static extern int CombineRgn(IntPtr hrgnDst, IntPtr hrgnSrc1, IntPtr hrgnSrc2, int fnCombineMode);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr hObject);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd,int attr,ref int value,int size);
    [DllImport("dwmapi.dll")] static extern int DwmExtendFrameIntoClientArea(IntPtr hWnd, ref MARGINS pMarInset);

    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct NCCALCSIZE_PARAMS { public RECT rgrc0, rgrc1, rgrc2; public IntPtr lppos; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
    [StructLayout(LayoutKind.Sequential)]
    struct MARGINS { public int cxLeftWidth, cxRightWidth, cyTopHeight, cyBottomHeight; }
    [StructLayout(LayoutKind.Sequential)]
    struct TRACKMOUSEEVENT { public uint cbSize; public uint dwFlags; public IntPtr hwndTrack; public uint dwHoverTime; }

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int PutBoolDelegate(IntPtr thisPtr, int val);

    // Enable WebView2 official ICoreWebView2Settings9::put_IsNonClientRegionSupportEnabled(TRUE)
    // via COM vtable so CSS `app-region: drag` / `no-drag` works natively at 0ms latency!
    static void EnableNativeNonClientRegions(CoreWebView2Settings settings) {
        try {
            var f = typeof(CoreWebView2Settings).GetField("_rawNative", BindingFlags.Instance | BindingFlags.NonPublic);
            if (f == null) return;
            object raw = f.GetValue(settings);
            if (raw == null) return;
            IntPtr unk = Marshal.GetIUnknownForObject(raw);
            try {
                Guid iid = new Guid("0528A73B-E92D-49F4-927A-E547DDDAA37D"); // ICoreWebView2Settings9
                IntPtr p9;
                if (Marshal.QueryInterface(unk, ref iid, out p9) == 0 && p9 != IntPtr.Zero) {
                    try {
                        IntPtr vtbl = Marshal.ReadIntPtr(p9);
                        IntPtr fnPut = Marshal.ReadIntPtr(vtbl, 38 * IntPtr.Size);
                        var put = (PutBoolDelegate)Marshal.GetDelegateForFunctionPointer(fnPut, typeof(PutBoolDelegate));
                        put(p9, 1);
                    } finally { Marshal.Release(p9); }
                }
            } finally { Marshal.Release(unk); }
        } catch {}
    }

    int ScalePx(int logicalPx) {
        uint dpi = 96;
        try { if (IsHandleCreated) dpi = GetDpiForWindow(Handle); } catch {}
        if (dpi == 0) dpi = 96;
        return Math.Max(4, (int)Math.Round(logicalPx * (dpi / 96.0)));
    }

    public int HitResizeZone(Point cp) {
        if (IsZoomed(Handle)) return 1;
        int w = ClientSize.Width, h = ClientSize.Height;
        int b = ScalePx(5), c = ScalePx(12);
        if (cp.Y < b) return cp.X < c ? 13 : cp.X >= w - c ? 14 : 12;
        if (cp.Y >= h - b) return cp.X < c ? 16 : cp.X >= w - c ? 17 : 15;
        if (cp.X < b) return 10;
        if (cp.X >= w - b) return 11;
        return 1;
    }

    void UpdateResizeRingRegion() {
        if (resizeRing == null || !resizeRing.IsHandleCreated || IsDisposed) return;
        bool zoomed = IsZoomed(Handle);
        if (zoomed) {
            if (resizeRing.Visible) resizeRing.Visible = false;
            return;
        }
        int w = ClientSize.Width, h = ClientSize.Height, b = ScalePx(5);
        if (w <= b * 2 || h <= b * 2) return;
        resizeRing.Bounds = new Rectangle(0, 0, w, h);
        IntPtr full = CreateRectRgn(0, 0, w, h);
        IntPtr inner = CreateRectRgn(b, b, w - b, h - b);
        IntPtr ring = CreateRectRgn(0, 0, 0, 0);
        CombineRgn(ring, full, inner, 4); // RGN_DIFF = hollow 5px outer resize border
        DeleteObject(full);
        DeleteObject(inner);
        SetWindowRgn(resizeRing.Handle, ring, false);
        if (!resizeRing.Visible) resizeRing.Visible = true;
        resizeRing.BringToFront();
    }

    // Dynamic micro-hole for #win-max: ONLY active while hovering the Maximize button!
    // Exposes Form.Handle at maxBtnRect so Windows 11 natively triggers the Snap Layouts
    // flyout menu via WM_NCHITTEST -> HTMAXBUTTON (9), while Form.OnPaint draws the exact
    // matching Liquid Glass vector button underneath so there is zero visual seam.
    void ActivateMaxSnapHole(Rectangle rect) {
        if (IsDisposed || !view.IsHandleCreated || rect.Width < 8 || rect.Height < 8) return;
        maxBtnRect = rect;
        maxBtnHover = true;
        maxHoleActive = true;
        Invalidate(Rectangle.Inflate(maxBtnRect, 4, 4));
        Update();
        int w = view.Width, h = view.Height;
        IntPtr full = CreateRectRgn(0, 0, w, h);
        IntPtr hole = CreateRectRgn(rect.Left, rect.Top, rect.Right, rect.Bottom);
        CombineRgn(full, full, hole, 4); // RGN_DIFF
        DeleteObject(hole);
        SetWindowRgn(view.Handle, full, true);
        TrackNonClientLeave();
    }

    void ClearMaxSnapHole() {
        if (!maxHoleActive) return;
        maxHoleActive = false;
        maxBtnHover = false;
        maxBtnDown = false;
        if (!IsDisposed && view.IsHandleCreated) {
            SetWindowRgn(view.Handle, IntPtr.Zero, true);
        }
    }

    void TrackNonClientLeave() {
        if (!IsHandleCreated) return;
        var tme = new TRACKMOUSEEVENT {
            cbSize = (uint)Marshal.SizeOf(typeof(TRACKMOUSEEVENT)),
            dwFlags = 0x00000012, // TME_LEAVE | TME_NONCLIENT
            hwndTrack = Handle,
            dwHoverTime = 0
        };
        TrackMouseEvent(ref tme);
    }

    protected override CreateParams CreateParams {
        get {
            var cp = base.CreateParams;
            // Preserve WS_THICKFRAME | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX
            // so Aero Snap, Win+Arrows, Win11 Snap Layouts, DWM shadow & taskbar animations all work natively!
            cp.Style |= 0x00040000 | 0x00C00000 | 0x00080000 | 0x00020000 | 0x00010000;
            return cp;
        }
    }

    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        if (!maxHoleActive || maxBtnRect.IsEmpty) return;
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;

        bool dark = IsDarkTheme(palette);
        // Match topbar chrome backdrop behind #win-max
        Color chromeBg = palette == "twilight" ? Color.FromArgb(34, 26, 52)
                       : dark ? Color.FromArgb(26, 33, 49)
                       : palette == "light" ? Color.FromArgb(248, 251, 255)
                       : palette == "sage" ? Color.FromArgb(244, 251, 247)
                       : Color.FromArgb(252, 248, 241);
        using (var bgBr = new SolidBrush(chromeBg))
            g.FillRectangle(bgBr, maxBtnRect);

        // Hover / Active frosted glass pill
        if (maxBtnHover || maxBtnDown) {
            Color pillFill = palette == "twilight"
                ? (maxBtnDown ? Color.FromArgb(72, 56, 108) : Color.FromArgb(56, 43, 84))
                : dark
                ? (maxBtnDown ? Color.FromArgb(62, 76, 106) : Color.FromArgb(48, 60, 86))
                : palette == "sage"
                ? (maxBtnDown ? Color.FromArgb(214, 234, 224) : Color.FromArgb(252, 255, 253))
                : (maxBtnDown ? Color.FromArgb(224, 232, 244) : Color.FromArgb(255, 255, 255));
            Color pillRim = palette == "twilight" ? Color.FromArgb(76, 235, 215, 255)
                          : dark ? Color.FromArgb(72, 255, 255, 255)
                          : palette == "sage" ? Color.FromArgb(64, 58, 114, 88)
                          : Color.FromArgb(64, 90, 115, 150);
            Rectangle pill = new Rectangle(maxBtnRect.X + 1, maxBtnRect.Y + 1, maxBtnRect.Width - 2, maxBtnRect.Height - 2);
            using (var path = RoundedRect(pill, ScalePx(7))) {
                using (var pBr = new SolidBrush(pillFill)) g.FillPath(pBr, path);
                using (var pPen = new Pen(pillRim, 1f)) g.DrawPath(pPen, path);
            }
        }

        // Crisp vector Maximize (□) or Restore (❐) glyph
        Color glyphColor = dark ? Color.FromArgb(228, 236, 248) : Color.FromArgb(52, 62, 78);
        float stroke = Math.Max(1.35f, ScalePx(1) * 1.15f);
        int s = ScalePx(10);
        int cx = maxBtnRect.X + (maxBtnRect.Width - s) / 2;
        int cy = maxBtnRect.Y + (maxBtnRect.Height - s) / 2;
        using (var pen = new Pen(glyphColor, stroke)) {
            if (IsZoomed(Handle)) {
                int s2 = ScalePx(8);
                int ox = maxBtnRect.X + (maxBtnRect.Width - s2) / 2 - ScalePx(1);
                int oy = maxBtnRect.Y + (maxBtnRect.Height - s2) / 2 + ScalePx(1);
                int off = ScalePx(2);
                // Back window (top & right edges)
                g.DrawLine(pen, ox + off, oy - off, ox + s2 + off, oy - off);
                g.DrawLine(pen, ox + s2 + off, oy - off, ox + s2 + off, oy + s2 - off);
                // Front window
                using (var fp = RoundedRect(new Rectangle(ox, oy, s2, s2), ScalePx(2)))
                    g.DrawPath(pen, fp);
            } else {
                using (var mp = RoundedRect(new Rectangle(cx, cy, s, s), ScalePx(2)))
                    g.DrawPath(pen, mp);
            }
        }
    }

    static GraphicsPath RoundedRect(Rectangle r, int radius) {
        int d = Math.Max(2, Math.Min(radius * 2, Math.Min(r.Width, r.Height)));
        var path = new GraphicsPath();
        path.AddArc(r.X, r.Y, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    protected override void WndProc(ref Message m) {
        // 0. Windows Shutdown / Restart / Logoff: mark shuttingDown immediately so no modal MessageBox
        //    or dead-WebView2 script calls can ever block shutdown or stack NullReferenceException dialogs!
        if (m.Msg == 0x0011) { // WM_QUERYENDSESSION
            shuttingDown = true;
            approved = true;
            m.Result = (IntPtr)1; // TRUE -> allow Windows to shut down cleanly
            return;
        }
        if (m.Msg == 0x0016) { // WM_ENDSESSION
            if (m.WParam != IntPtr.Zero) {
                shuttingDown = true;
                approved = true;
            }
            base.WndProc(ref m);
            return;
        }

        // 1. Collapse standard Win32 titlebar to 0px while compensating Maximized overhang!
        if (m.Msg == 0x0083 && m.WParam != IntPtr.Zero) { // WM_NCCALCSIZE
            if (IsZoomed(m.HWnd)) {
                var nccsp = (NCCALCSIZE_PARAMS)Marshal.PtrToStructure(m.LParam, typeof(NCCALCSIZE_PARAMS));
                IntPtr hMon = MonitorFromWindow(m.HWnd, 2 /* MONITOR_DEFAULTTONEAREST */);
                var mi = new MONITORINFO { cbSize = Marshal.SizeOf(typeof(MONITORINFO)) };
                if (GetMonitorInfo(hMon, ref mi)) {
                    RECT work = mi.rcWork;
                    // Auto-hide taskbar compatibility: leave 1px if work area equals full monitor
                    if (work.Left == mi.rcMonitor.Left && work.Top == mi.rcMonitor.Top &&
                        work.Right == mi.rcMonitor.Right && work.Bottom == mi.rcMonitor.Bottom) {
                        work.Bottom -= 1;
                    }
                    nccsp.rgrc0 = work;
                    Marshal.StructureToPtr(nccsp, m.LParam, false);
                }
            }
            m.Result = IntPtr.Zero;
            return;
        }

        // 2. Non-client hit-testing for 8-direction resize & Windows 11 Snap Layouts (HTMAXBUTTON = 9)
        if (m.Msg == 0x0084) { // WM_NCHITTEST
            int lp = m.LParam.ToInt32();
            Point sp = new Point((short)(lp & 0xFFFF), (short)((lp >> 16) & 0xFFFF));
            Point cp = PointToClient(sp);
            int rz = HitResizeZone(cp);
            if (rz != 1) { m.Result = (IntPtr)rz; return; }
            if (maxHoleActive && maxBtnRect.Contains(cp)) {
                m.Result = (IntPtr)9; // HTMAXBUTTON -> triggers Windows 11 Snap Layouts flyout!
                return;
            }
            m.Result = (IntPtr)1; // HTCLIENT
            return;
        }

        // 3. Prevent legacy Win95 GDI button painting on HTMAXBUTTON while keeping click & Snap Layouts!
        if (m.Msg == 0x00A0) { // WM_NCMOUSEMOVE
            if ((int)m.WParam == 9 && maxHoleActive) {
                if (!maxBtnHover) { maxBtnHover = true; Invalidate(maxBtnRect); }
                TrackNonClientLeave();
                m.Result = IntPtr.Zero;
                return;
            } else if (maxHoleActive) {
                ClearMaxSnapHole();
            }
        }
        if (m.Msg == 0x00A1 && (int)m.WParam == 9) { // WM_NCLBUTTONDOWN on HTMAXBUTTON
            maxBtnDown = true;
            Invalidate(maxBtnRect);
            m.Result = IntPtr.Zero;
            return;
        }
        if (m.Msg == 0x00A2 && (int)m.WParam == 9) { // WM_NCLBUTTONUP on HTMAXBUTTON
            bool wasDown = maxBtnDown;
            ClearMaxSnapHole();
            if (wasDown) ToggleMaximize();
            m.Result = IntPtr.Zero;
            return;
        }
        if (m.Msg == 0x02A2 || m.Msg == 0x02A3) { // WM_NCMOUSELEAVE / WM_MOUSELEAVE
            if (maxHoleActive && !maxBtnRect.Contains(PointToClient(Cursor.Position))) {
                ClearMaxSnapHole();
            }
        }

        base.WndProc(ref m);
    }

    void ToggleMaximize() {
        ClearMaxSnapHole();
        WindowState = IsZoomed(Handle) ? FormWindowState.Normal : FormWindowState.Maximized;
    }

    void ShowSystemMenu(Point screenPt) {
        IntPtr hMenu = GetSystemMenu(Handle, false);
        if (hMenu == IntPtr.Zero) return;
        int cmd = TrackPopupMenu(hMenu, 0x0100 /* TPM_RETURNCMD */, screenPt.X, screenPt.Y, 0, Handle, IntPtr.Zero);
        if (cmd != 0) SendMessage(Handle, 0x0112 /* WM_SYSCOMMAND */, (IntPtr)cmd, IntPtr.Zero);
    }

    static string palette="paper";
    static string ThemeFile {get{return Path.Combine(data,"theme.txt");}}
    static bool ValidTheme(string value){return value=="light"||value=="paper"||value=="sage"||value=="dark"||value=="twilight";}
    static bool IsDarkTheme(string value){return value=="dark"||value=="twilight";}

    Color SurfaceColor(){
        if(palette=="dark")return Color.FromArgb(14,18,28);
        if(palette=="twilight")return Color.FromArgb(19,15,30);
        if(palette=="light")return Color.FromArgb(234,242,252);
        if(palette=="sage")return Color.FromArgb(230,242,236);
        return Color.FromArgb(243,237,225);
    }

    // Apply DWM native drop shadow, Windows 11 rounded corners, and 1px hairline border color!
    void PaintCaption(){
        if(IsDisposed||!IsHandleCreated)return;
        int dark=IsDarkTheme(palette)?1:0;
        Color surface=SurfaceColor();
        BackColor=surface;
        try{view.DefaultBackgroundColor=surface;}catch{}
        if(SystemInformation.HighContrast)return;

        // Extend 1px frame into client area so DWM renders the full native ambient drop shadow
        var margins = new MARGINS { cxLeftWidth = 0, cxRightWidth = 0, cyTopHeight = 1, cyBottomHeight = 0 };
        try { DwmExtendFrameIntoClientArea(Handle, ref margins); } catch {}

        int round = 2; // DWMWCP_ROUND
        DwmSetWindowAttribute(Handle, 33, ref round, 4);
        DwmSetWindowAttribute(Handle, 20, ref dark, 4);

        // DWMWA_BORDER_COLOR (34): Crisp 1-physical-pixel DWM glass border!
        Color rim = palette == "twilight" ? Color.FromArgb(76, 58, 108)
                  : dark == 1 ? Color.FromArgb(52, 65, 92)
                  : palette == "light" ? Color.FromArgb(196, 212, 234)
                  : palette == "sage" ? Color.FromArgb(182, 210, 196)
                  : Color.FromArgb(210, 201, 184);
        int borderColor = ColorTranslator.ToWin32(rim);
        DwmSetWindowAttribute(Handle, 34, ref borderColor, 4);

        int capColor = ColorTranslator.ToWin32(surface);
        int textColor = ColorTranslator.ToWin32(dark==1?Color.FromArgb(236,241,249):Color.FromArgb(28,34,44));
        DwmSetWindowAttribute(Handle, 35, ref capColor, 4);
        DwmSetWindowAttribute(Handle, 36, ref textColor, 4);
    }

    void SyncMaximizedDom() {
        if (shuttingDown || !ready || IsDisposed || !IsHandleCreated || view == null || view.CoreWebView2 == null) return;
        bool z = IsZoomed(Handle);
        lastZoomed = z;
        try {
            var _ = view.ExecuteScriptAsync("document.documentElement.dataset.maximized='" + (z ? "1" : "0") + "';");
        } catch {}
    }

    async Task SyncTheme(){
        if (shuttingDown || IsDisposed) return;
        PaintCaption();
        if(ready && !IsDisposed && view != null && view.CoreWebView2 != null){
            string z = IsZoomed(Handle) ? "1" : "0";
            try {
                await view.ExecuteScriptAsync("window.desktopTheme='"+palette+"';document.documentElement.dataset.theme=window.desktopTheme;document.documentElement.dataset.maximized='"+z+"';if(window.applyDesktopTheme)window.applyDesktopTheme(window.desktopTheme)");
            } catch {}
        }
    }
    static async Task SetTheme(string value){
        if(!ValidTheme(value))return;
        palette=value;
        var all=new List<Desktop>(windows.Values);
        if(library!=null)all.Add(library);
        await Task.WhenAll(all.ConvertAll(w=>w.SyncTheme()));
        File.WriteAllText(ThemeFile,palette);
    }
    [STAThread] static void Main(string[] args){
        SetProcessDPIAware();
        updateReady = Environment.GetEnvironmentVariable("TEX_UPDATE_READY");
        Environment.SetEnvironmentVariable("TEX_UPDATE_READY",null);
        Application.EnableVisualStyles();
        try { Microsoft.Win32.SystemEvents.SessionEnding += delegate { shuttingDown = true; }; } catch {}
        Directory.CreateDirectory(data);
        try{string saved=File.ReadAllText(ThemeFile).Trim();if(ValidTheme(saved))palette=saved;}catch(IOException){}
        if(args.Length==1&&args[0].StartsWith("pdf:")){
            string raw=Encoding.UTF8.GetString(Convert.FromBase64String(args[0].Substring(4)));
            string tmp=Path.Combine(data,Guid.NewGuid().ToString("N"));
            File.WriteAllText(tmp,raw);File.Move(tmp,tmp+".pdfjump");
        }
        bool first;
        wake = new EventWaitHandle(false, EventResetMode.AutoReset,
            "Local\\TeXAnnotatorDesktop"+data.ToLowerInvariant().GetHashCode(),out first);
        if(!first){wake.Set();return;}
        ReceivePdf();
        ThreadPool.RegisterWaitForSingleObject(wake,delegate(object o,bool timed){
            try{ Desktop w = library ?? new List<Desktop>(windows.Values)[0];
                 w.BeginInvoke(new Action(ReceivePdf)); }catch{}
        },null,-1,false);
        Application.Run();
    }
    static void ReceivePdf(){
        if(installing || shuttingDown)return;
        bool handled=false;
        foreach(string path in Directory.GetFiles(data,"*.pdfjump")){
            try{
                var info=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(path));
                File.Delete(path);
                string key=(string)info["project"];
                if(!System.Text.RegularExpressions.Regex.IsMatch(key,"^[a-f0-9]{12}$"))continue;
                if(changingProjects.Contains(key))continue;
                if(!windows.ContainsKey(key))windows[key]=new Desktop(key);
                windows[key].ReceiveLocation(info);handled=true;
            }catch(Exception e){MessageBox.Show(e.Message);}
        }
        if(!handled)ShowLibrary();
    }
    async void ReceiveLocation(Dictionary<string,object> info){
        try{
            RaiseWindow();WindowState=FormWindowState.Normal;
            var area=Screen.FromPoint(new Point(Convert.ToInt32(info["screen"]),Convert.ToInt32(info["top"]))).WorkingArea;
            MinimumSize=new Size(560,460);
            Bounds=new Rectangle(area.Left+area.Width/2,area.Top,area.Width-area.Width/2,area.Height);
            for(int i=0;i<100&&!IsDisposed;i++){
                if(ready&&await view.ExecuteScriptAsync("window.projectReady===true")=="true"){
                    await view.ExecuteScriptAsync("window.receivePdfLocation("+json.Serialize(info)+")");return;
                }
                await Task.Delay(120);
            }
        }catch(Exception e){if(!IsDisposed)Error(e);}
    }
    void OpenPdf(string request){
        var q=json.Deserialize<Dictionary<string,object>>(request);
        var path=Path.GetFullPath(Path.Combine(paper,(string)q["path"]));
        if(!path.StartsWith(paper.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase)||!path.EndsWith(".pdf",StringComparison.OrdinalIgnoreCase)||!File.Exists(path))throw new Exception("请先编译 PDF。");
        var install=Directory.GetParent(app.TrimEnd('\\'));
        string suffix=install.Name.StartsWith("tex-annotator",StringComparison.OrdinalIgnoreCase)?install.Name.Substring("tex-annotator".Length):"";
        var parentDir=install.Parent.FullName;
        string exe=null;
        foreach(var cand in new[]{"pdf-annotator"+suffix,"pdf-annotator","pdf-annotator-portable"}){
            var p=Path.Combine(parentDir,cand,"PDFAnnotator.exe");
            if(File.Exists(p)){exe=p;break;}
        }
        if(exe==null)throw new Exception("请将 PDF Annotator 放在同级的 pdf-annotator"+suffix+" 或 pdf-annotator 文件夹。");
        q["path"]=path;q["project"]=id;q["name"]=Text.Split('·')[0].Trim();
        q["edition"]=install.Name;
        string token=Convert.ToBase64String(Encoding.UTF8.GetBytes(json.Serialize(q)));
        if(!testing)Process.Start(new ProcessStartInfo(exe,"link:"+token){WorkingDirectory=Path.GetDirectoryName(exe),UseShellExecute=false});
    }
    static void ShowLibrary(){
        if(library==null) library=new Desktop(null);
        library.RaiseWindow();
    }
    void RaiseWindow(){
        if(WindowState==FormWindowState.Minimized) WindowState=FormWindowState.Normal;
        Show(); Activate(); BringToFront();
    }
    void RestoreBoundsFile(){
        if(!File.Exists(BoundsFile))return;
        try{
            var b=Array.ConvertAll(File.ReadAllLines(BoundsFile),int.Parse);
            var rect=new Rectangle(b[0],b[1],b[2],b[3]);
            if(Screen.FromRectangle(rect).WorkingArea.IntersectsWith(rect)){
                StartPosition=FormStartPosition.Manual; Bounds=rect;
                if(b[4]==1) WindowState=FormWindowState.Maximized;
            }
        }catch{}
    }
    Desktop(string key){
        id=key;
        if(updateReady!=null)Enabled=false;
        DoubleBuffered=true;
        Text="TeX Annotator";
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition=FormStartPosition.CenterScreen;
        MinimumSize=new Size(880,590);
        Size=id==null?new Size(1120,740):new Size(1480,940);
        if(id==null)RestoreBoundsFile();
        Color initSurface=SurfaceColor();
        BackColor=initSurface;
        try{view.DefaultBackgroundColor=initSurface;}catch{}

        resizeRing = new ResizeFrameRing(this);
        view.Dock=DockStyle.Fill;
        Controls.Add(resizeRing);
        Controls.Add(view);
        resizeRing.BringToFront();

        Resize += delegate {
            ClearMaxSnapHole();
            UpdateResizeRingRegion();
            bool z = IsHandleCreated && IsZoomed(Handle);
            if (z != lastZoomed) SyncMaximizedDom();
        };
        Deactivate += delegate { ClearMaxSnapHole(); };

        Shown+=async delegate {
            try {
                if (shuttingDown || IsDisposed) return;
                PaintCaption();
                UpdateResizeRingRegion();
                await Init();
                UpdateResizeRingRegion();
            } catch(Exception e){if(!shuttingDown && !IsDisposed){Error(e);approved=true;Close();}}
        };
        Activated+=delegate {if(!shuttingDown && id==null && ready) RefreshLibrary();};
        FormClosing+=CheckClose;
        FormClosed+=delegate {
            ready = false;
            try{
                Rectangle r=WindowState==FormWindowState.Normal?Bounds:RestoreBounds;
                if(id==null||paper!=null)File.WriteAllLines(BoundsFile,new[]{r.X.ToString(),r.Y.ToString(),r.Width.ToString(),r.Height.ToString(),WindowState==FormWindowState.Maximized?"1":"0"});
            }catch{}
            var srv = server; server = null;
            if(srv!=null){try{srv.StandardInput.Close();}catch{}try{srv.Dispose();}catch{}}
            if(id==null)library=null;else {windows.Remove(id);if(!shuttingDown && library!=null && !library.IsDisposed && library.ready)library.RefreshLibrary();}
            if(library==null && windows.Count==0)Application.ExitThread();
        };
    }
    void Error(Exception e){
        if(shuttingDown || IsDisposed || Disposing) return;
        if(testing)File.AppendAllText(Path.Combine(data,"result.txt"),e.ToString());
        else MessageBox.Show(this,e.Message,"TeX Annotator",MessageBoxButtons.OK,MessageBoxIcon.Warning);
    }
    async void CheckClose(object sender,FormClosingEventArgs e){
        if(shuttingDown || e.CloseReason==CloseReason.WindowsShutDown || e.CloseReason==CloseReason.TaskManagerClosing || e.CloseReason==CloseReason.ApplicationExitCall){
            shuttingDown=true;
            approved=true;
            return;
        }
        if(approved||!ready||id==null||IsDisposed||view==null||view.CoreWebView2==null)return;
        e.Cancel=true;
        if(closing)return;
        closing=true;
        try{
            if(shuttingDown||IsDisposed||view==null||view.CoreWebView2==null)return;
            if(await view.ExecuteScriptAsync("window.canLeave?.()")=="false" &&
                !shuttingDown &&
                MessageBox.Show(this,"源码尚未保存。确定放弃更改并关闭窗口？","关闭项目",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            if(shuttingDown||IsDisposed||view==null||view.CoreWebView2==null)return;
            string raw=await view.ExecuteScriptAsync("window.saveLayout?.()");
            if(!string.IsNullOrEmpty(raw)&&raw!="null"){
                string contents=json.Deserialize<string>(raw);
                if(contents!=null) File.WriteAllText(LayoutFile,contents);
            }
        }catch(Exception ex){if(!shuttingDown && !IsDisposed)Error(ex);}
        finally{closing=false;}
        approved=true; if(!IsDisposed)Close();
    }
    async Task<string> Run(object request,bool keep=false,bool update=false){
        if(shuttingDown)return "{}";
        var info=new ProcessStartInfo(Path.Combine(app,"runtime","python","python.exe"),update?"-B -X utf8 updates.py":"-B -X utf8 desktop.py"){
            WorkingDirectory=app, UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,
            RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8};
        var proc=Process.Start(info);
        if(keep)server=proc;
        proc.ErrorDataReceived+=delegate(object sender, DataReceivedEventArgs args){if(testing && args.Data!=null)Trace(args.Data);};
        proc.BeginErrorReadLine();
        byte[] line=Encoding.UTF8.GetBytes(json.Serialize(request)+"\n");
        proc.StandardInput.BaseStream.Write(line,0,line.Length);
        proc.StandardInput.BaseStream.Flush();
        if(!keep)proc.StandardInput.Close();
        Trace("started "+proc.Id); var output=await proc.StandardOutput.ReadLineAsync();Trace("response");
        if(output==null){
            if(!keep)try{proc.Dispose();}catch{}
            if(shuttingDown||IsDisposed)return "{}";
            throw new Exception("项目进程启动失败，请检查 runtime 和程序文件是否完整。");
        }
        if(!keep)proc.Dispose();
        if(output.StartsWith("{")){
            var obj=json.Deserialize<Dictionary<string,object>>(output);
            if(obj.ContainsKey("error"))throw new Exception((string)obj["error"]);
        }
        return output;
    }
    void Trace(string msg){if(testing)File.AppendAllText(Path.Combine(data,"result.txt"),DateTime.Now+" "+id+" "+msg+"\n");}
    async Task Init(){
        Trace("init");
        var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(data,"WebView2"),new CoreWebView2EnvironmentOptions("--no-proxy-server --enable-features=FluentOverlayScrollbar,OverlayScrollbar,msWebView2EnableDraggableRegions"));
        await view.EnsureCoreWebView2Async(env);
        var core=view.CoreWebView2;
        EnableNativeNonClientRegions(core.Settings);
        core.Settings.AreDevToolsEnabled=false;
        core.Settings.AreBrowserAcceleratorKeysEnabled=false;
        core.Settings.IsZoomControlEnabled=false;
        core.Settings.AreDefaultContextMenusEnabled=false;
        core.Settings.IsStatusBarEnabled=false;
        core.NewWindowRequested+=(s,e)=>{e.Handled=true;};
        core.WebMessageReceived+=Message;
        await core.AddScriptToExecuteOnDocumentCreatedAsync("window.desktopTesting="+(testing?"true":"false")+";window.desktopVersion="+json.Serialize(File.ReadAllText(Path.Combine(app,"..","VERSION")).Trim())+";window.desktopTheme='"+palette+"';document.documentElement.dataset.maximized='"+(IsZoomed(Handle)?"1":"0")+"';");
        core.NavigationCompleted+=async (s,e)=>{
            if(shuttingDown || IsDisposed) return;
            Trace("nav "+e.WebErrorStatus); ready=e.IsSuccess;
            if(!ready){Error(new Exception("窗口加载失败 "+e.WebErrorStatus));return;}
            UpdateResizeRingRegion();
            await SyncTheme();
            if(id==null) RefreshLibrary();
            if(testing) await Smoke();
        };
        if(id==null){
            origin=new Uri(Path.Combine(app,"web","home.html")).AbsoluteUri;
            Text="项目库  ·  TeX Annotator";
        }else{
            var config=json.Deserialize<Dictionary<string,string>>(await Run(new{action="open",id=id},true));
            paper=config["root"];
            RestoreBoundsFile();
            origin="https://project-"+id+".invalid/index.html";
            core.SetVirtualHostNameToFolderMapping("project-"+id+".invalid",Path.Combine(app,"web"),CoreWebView2HostResourceAccessKind.Deny);
            Text=config["name"]+"  ·  TeX Annotator";
            if(File.Exists(LayoutFile))await core.AddScriptToExecuteOnDocumentCreatedAsync("try{window.savedLayout=JSON.parse("+json.Serialize(File.ReadAllText(LayoutFile))+")}catch{}");
        }
        core.NavigationStarting+=(s,e)=>{if(e.Uri.Split('#')[0]!=origin)e.Cancel=true;};
        Trace("navigate "+origin); core.Navigate(origin);
    }
    async void RefreshLibrary(){
        if(shuttingDown || IsDisposed || !ready) return;
        try{
            var result=await Run(new{action="list"});
            if(!shuttingDown && !IsDisposed && ready && view!=null && view.CoreWebView2!=null)
                view.CoreWebView2.PostWebMessageAsJson(result);
            if(!IsDisposed && ready && updateReady!=null)await ConfirmUpgrade();
        }
        catch(Exception e){if(!shuttingDown && !IsDisposed)Error(e);}
    }
    void Open(string key){
        if(installing || shuttingDown || changingProjects.Contains(key))return;
        if(!System.Text.RegularExpressions.Regex.IsMatch(key,"^[a-f0-9]{12}$"))return;
        if(!windows.ContainsKey(key))windows[key]=new Desktop(key);
        windows[key].RaiseWindow();
    }
    SemaphoreSlim pipe = new SemaphoreSlim(1,1);
    async Task Forward(string msg){
        if(shuttingDown || IsDisposed || server==null) return;
        await pipe.WaitAsync();
        try{
            var srv = server;
            if(shuttingDown || IsDisposed || srv==null) return;
            var bytes=Encoding.UTF8.GetBytes(msg+"\n");
            await srv.StandardInput.BaseStream.WriteAsync(bytes,0,bytes.Length);
            await srv.StandardInput.BaseStream.FlushAsync();
            string reply=await srv.StandardOutput.ReadLineAsync();
            if(shuttingDown || IsDisposed) return;
            if(reply==null)throw new Exception("项目进程已退出，请重新打开项目。");
            if(view!=null && view.CoreWebView2!=null) view.CoreWebView2.PostWebMessageAsJson(reply);
        }finally{pipe.Release();}
    }

    bool HandleWindowCommand(string msg) {
        if (msg == "win:min") { ClearMaxSnapHole(); WindowState = FormWindowState.Minimized; return true; }
        if (msg == "win:max") { ToggleMaximize(); return true; }
        if (msg == "win:close") { ClearMaxSnapHole(); Close(); return true; }
        if (msg == "win:drag") {
            ClearMaxSnapHole();
            ReleaseCapture();
            SendMessage(Handle, 0x00A1 /* WM_NCLBUTTONDOWN */, (IntPtr)2 /* HTCAPTION */, IntPtr.Zero);
            return true;
        }
        if (msg == "win:menu") {
            ClearMaxSnapHole();
            ShowSystemMenu(Cursor.Position);
            return true;
        }
        if (msg.StartsWith("win:max-enter:")) {
            var parts = msg.Substring(14).Split(',');
            if (parts.Length == 4) {
                int x, y, w, h;
                if (int.TryParse(parts[0], out x) && int.TryParse(parts[1], out y) &&
                    int.TryParse(parts[2], out w) && int.TryParse(parts[3], out h)) {
                    ActivateMaxSnapHole(new Rectangle(x, y, w, h));
                }
            }
            return true;
        }
        if (msg == "win:max-leave") {
            if (!maxBtnRect.Contains(PointToClient(Cursor.Position))) ClearMaxSnapHole();
            return true;
        }
        return false;
    }

    async void Message(object sender, CoreWebView2WebMessageReceivedEventArgs e){
        if(shuttingDown || IsDisposed || view==null || view.CoreWebView2==null) return;
        try{
            if(e.Source.Split('#')[0]!=origin)return;
            string rawStr = null;
            try { rawStr = e.TryGetWebMessageAsString(); } catch {}
            if (installing) return;
            if (rawStr != null && rawStr.StartsWith("updates:")) { await UpdateRequest(rawStr.Substring(8)); return; }
            if (rawStr != null && rawStr.StartsWith("win:") && HandleWindowCommand(rawStr)) return;

            if(id!=null){
                string msg=rawStr ?? e.TryGetWebMessageAsString();
                if(msg.StartsWith("{")){await Forward(msg);return;}
                if(msg.StartsWith("reader:")){await Run(new{action="pdfLocator",id=id});OpenPdf(msg.Substring(7));return;}
                if(msg.StartsWith("theme:")){await SetTheme(msg.Substring(6));return;}
                if(msg=="home")ShowLibrary();
                if(msg=="folder")Process.Start("explorer.exe","\""+paper+"\"");
                return;
            }
            var req=json.Deserialize<Dictionary<string,string>>(e.WebMessageAsJson);
            string action=req["action"];
            if(action=="theme"){
                await SetTheme(req["value"]);
                return;
            }
            if(action=="libraryFolder"){
                var location=testing?Path.Combine(data,"TestProjects"):Path.Combine(Directory.GetParent(app.TrimEnd(Path.DirectorySeparatorChar)).FullName,"Projects");
                Directory.CreateDirectory(location);
                Process.Start("explorer.exe","\""+location+"\"");
                return;
            }
            if(action=="pick"){
                using(var dlg=new OpenFileDialog{Filter="LaTeX 主文件 (*.tex)|*.tex",Title="选择要导入的项目主文件"}){
                    if(dlg.ShowDialog(this)!=DialogResult.OK)return;
                    selected=dlg.FileName;
                    view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new{file=selected,name=Path.GetFileNameWithoutExtension(selected).ToLower()=="main"?Path.GetFileName(Path.GetDirectoryName(selected)):Path.GetFileNameWithoutExtension(selected)}));
                }
            }else if(action=="open")Open(req["id"]);
            else if(action=="trash" || action=="restoreTrash" || action=="purge" ||
                    action=="rename" || action=="pin" || action=="archive"){
                string key=req["id"];
                bool removing=action=="trash" || action=="restoreTrash" || action=="purge";
                if(removing && windows.ContainsKey(key))throw new Exception("请先关闭该项目窗口，再进行删除或还原。");
                if(!changingProjects.Add(key))throw new Exception("项目操作进行中，请稍后再试。");
                try {
                    await Run(req);
                    if(IsDisposed)return;
                    if(action=="rename" && windows.ContainsKey(key))windows[key].Text=req["name"].Trim()+"  ·  TeX Annotator";
                    if(action=="rename")await view.ExecuteScriptAsync("finish()");
                    if(removing)await view.ExecuteScriptAsync("archiveFinished()");
                } finally {
                    changingProjects.Remove(key);
                    if(!IsDisposed)RefreshLibrary();
                }
            }
            else if(action=="create"){
                req.Remove("source");
                if(req["kind"]=="import"){
                    if(selected==null)throw new Exception("请先选择主文件");
                    req["source"]=selected;
                }
                var row=json.Deserialize<Dictionary<string,object>>(await Run(req));
                if(IsDisposed)return;
                string key=(string)row["id"];
                Open(key);
                await view.ExecuteScriptAsync("finish()");
                RefreshLibrary();
            }
        }catch(Exception ex){if(!shuttingDown && !IsDisposed){Error(ex);if(id==null && view!=null && view.CoreWebView2!=null){try{var reset=view.ExecuteScriptAsync("unlock();archiveFinished()");}catch{}}}}
    }
    async Task Smoke(){
        await Task.Delay(1400);
        var r=await view.ExecuteScriptAsync(id==null?"document.querySelectorAll('.row').length":"[window.projectReady,document.querySelector('#current-file-title').textContent,!!window.katex,window.canLeave?.()]");
        File.AppendAllText(Path.Combine(data,"result.txt"),(id??"home")+" "+r+"\n");
        if(id==null){
            Trace("library "+await view.ExecuteScriptAsync("(()=>{const original=projects; projects=[{name:'A',main:'a.tex'},{name:'Z',main:'z.tex',pinned:true},{name:'B',main:'b.tex',archived:true}]; render();const all=[...document.querySelectorAll('.open strong')].map(x=>x.textContent);document.querySelector('[data-filter=archive]').click();const archived=document.querySelector('.open strong').textContent;projects=original;document.querySelector('[data-filter=all]').click();return [all,archived,document.querySelectorAll('aside section button').length]})()"));
            await view.ExecuteScriptAsync("document.querySelector('#create').click(); document.querySelector('#title').value='桌面验证';document.querySelector('.primary').click()");
            await Task.Delay(500);
            await view.ExecuteScriptAsync("document.querySelectorAll('.open')[1]?.click()");
            await Task.Delay(6500);
        }else{
            Trace("preferences "+await view.ExecuteScriptAsync("(()=>{const nav=document.querySelector('#nav-sidebar'),btn=document.querySelector('#btn-toggle-nav'),dlg=document.querySelector('#settings');const old=nav.classList.contains('collapsed');if(old)btn.click();const prefs=document.querySelector('#preferences');const a=prefs.offsetWidth>0;prefs.click();const b=dlg.open;dlg.close();btn.click();const gear=document.querySelector('.topbar #preferences');const c=gear.offsetWidth>0;gear.click();const d=dlg.open;dlg.close();if(!old)btn.click();return [a,b,c,d]})()"));
            await view.ExecuteScriptAsync(File.ReadAllText(Path.Combine(app,"test-position.js")));
            await Task.Delay(1300);
            Trace("mapping "+await view.ExecuteScriptAsync("window.mapResults"));
            await view.ExecuteScriptAsync("document.querySelector('[data-mode=source]').click(); const ta=document.querySelector('.source-textarea');ta.value+='% "+id+"';ta.dispatchEvent(new Event('input'));ta.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true,cancelable:true}))");
            await Task.Delay(900);
            Trace("saved "+File.ReadAllText(Path.Combine(paper,"main.tex")).Contains(id)+" "+await view.ExecuteScriptAsync("window.canLeave()"));
            if(!File.ReadAllText(Path.Combine(paper,"main.tex")).Contains(id))approved=true;
        }
        Close();
    }
}
