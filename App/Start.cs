using System;
using System.IO;
using System.Diagnostics;
using System.Windows.Forms;
class Start {
    [STAThread] static void Main(){
        var folder=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"App");
        try{Process.Start(new ProcessStartInfo(Path.Combine(folder,"TeXAnnotator.exe")){WorkingDirectory=folder,UseShellExecute=false});}
        catch(Exception ex){MessageBox.Show(ex.Message,"TeX Annotator");}
    }
}
