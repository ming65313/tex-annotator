using System;
using System.IO;
using System.Diagnostics;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Windows.Forms;

partial class Desktop {
    static bool updating, installing;
    static string updateReady;
    static string updates { get { return Path.Combine(data, "Updates"); } }

    async Task UpdateRequest(string message) {
        var req = json.Deserialize<Dictionary<string,object>>(message);
        string action = (string)req["action"];
        bool background = action == "auto";
        if ((testing && action != "settings") || installing || (background && (updating || id != null))) return;
        if (updating) {
            await view.ExecuteScriptAsync("window.updateReply({error:'正在执行其他更新操作，请稍后再试。'})");
            return;
        }
        updating = true;
        string error = null, script = null;
        try {
            if (action == "download" && !File.Exists(Path.Combine(app, "Desktop.cs"))) {
                var open = new List<Desktop>(windows.Values);
                if (library != null) open.Add(library);
                foreach (var w in open) await CheckUpdateSafe(w);
            }
            string result = await Run(req, false, true);
            if (IsDisposed || shuttingDown || !ready) return;
            var reply = json.Deserialize<Dictionary<string,object>>(result);
            if (background && reply.Count == 0) return;
            if (action == "download" && reply.ContainsKey("job")) {
                await RestartForUpdate((string)reply["job"]);
                return;
            }
            if (action == "download" && reply.ContainsKey("downloaded"))
                Process.Start("explorer.exe", "\"" + updates + "\"");
            script = "window.updateReply(" + json.Serialize(reply) + "," + (background ? "true" : "false") + ")";
        } catch (Exception ex) {
            error = ex.Message;
        } finally { updating = false; }
        if (script != null && !IsDisposed && !shuttingDown) await view.ExecuteScriptAsync(script);
        if (error != null && !background && !IsDisposed && !shuttingDown)
            await view.ExecuteScriptAsync("window.updateReply(" + json.Serialize(new {error=error}) + ")");
    }

    static async Task CheckUpdateSafe(Desktop w) {
        if (!w.ready || w.closing || w.pipe.CurrentCount == 0 ||
            await w.view.ExecuteScriptAsync("window.updateSafe?.() === true") != "true")
            throw new Exception("请先保存全部源码，关闭其他对话框并等待项目操作完成，再重试。");
    }

    async Task RestartForUpdate(string name) {
        if (!System.Text.RegularExpressions.Regex.IsMatch(name, @"^job-[a-z0-9_]+$"))
            throw new Exception("无效的更新目录");
        string job = Path.Combine(updates, name);
        var all = new List<Desktop>(windows.Values);
        if (library != null) all.Add(library);
        installing = true;
        try {
            foreach (var w in all) w.Enabled = false;
            foreach (var w in all) {
                await CheckUpdateSafe(w);
                if (w.id != null) {
                    string raw = await w.view.ExecuteScriptAsync("window.saveLayout()");
                    File.WriteAllText(w.LayoutFile, json.Deserialize<string>(raw));
                }
            }
            if (windows.Count + (library == null ? 0 : 1) != all.Count)
                throw new Exception("窗口发生变化，请重试。");
            var info = new ProcessStartInfo(Path.Combine(job,"python","python.exe"),
                "-B -X utf8 apply.py " + Process.GetCurrentProcess().Id) {
                    WorkingDirectory = job, UseShellExecute = false, CreateNoWindow = true
                };
            using (var helper = Process.Start(info)) {
                for (int i=0; i<100 && !helper.HasExited && !File.Exists(Path.Combine(job,"waiting")); ++i)
                    await Task.Delay(100);
                if (helper.HasExited || !File.Exists(Path.Combine(job,"waiting")))
                    throw new Exception("更新助手启动失败，未关闭应用。");
                File.WriteAllText(Path.Combine(job,"commit"), "");
            }
            shuttingDown = true;
            Application.Exit();
        } finally {
            if (!shuttingDown) {
                installing = false;
                foreach (var w in all) if (!w.IsDisposed) w.Enabled = true;
            }
        }
    }

    async Task ConfirmUpgrade() {
        if (updateReady == null || id != null || testing) return;
        var marker = new FileInfo(updateReady);
        if (marker.Name != "ready" || marker.Directory.Parent.FullName != new DirectoryInfo(updates).FullName ||
            !marker.Directory.Name.StartsWith("job-")) return;
        if (await view.ExecuteScriptAsync("typeof window.updateReply==='function' && typeof render==='function'") != "true")
            return;
        File.WriteAllText(marker.FullName, "");
        updateReady = null;
        Enabled = true;
    }
}
