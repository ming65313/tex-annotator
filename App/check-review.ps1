$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$env:TEX_DESKTOP_TEST='1'
$key=& runtime/python/python.exe -B -X utf8 check-review.py
if($LASTEXITCODE){throw 'CLI test failed'}
$source=Get-Content Desktop.cs -Raw -Encoding utf8
$source=$source.Substring(0,$source.IndexOf("    async Task Smoke(){"))+@'
    async Task DragTest(string selector){
        string js="document.querySelector('#"+selector+"').getBoundingClientRect()";
        var point=json.Deserialize<int[]>(await view.ExecuteScriptAsync("(()=>{let r="+js+";return [Math.round(r.left+r.width/2),Math.round(r.top+30)]})()"));
        await view.ExecuteScriptAsync(@"(()=>{window.dragStats={frames:[],positions:new Set(),start:performance.now()};
        const s=window.dragStats;(function sample(t){if(s.stop)return;
        if(s.last)s.frames.push(Math.round(t-s.last));s.last=t;
        s.positions.add(Math.round(document.querySelector('#"+selector+@"').getBoundingClientRect().left));
        requestAnimationFrame(sample)})(performance.now())})()");
        int x=point[0],y=point[1];
        for(int i=0;i<=41;i++){
            string type=i==0?"mousePressed":i==41?"mouseReleased":"mouseMoved";
            if(i==41)await view.ExecuteScriptAsync("window.dragStats.before=window.dragStats.frames.length");
            var payload=new {type=type,x=x-Math.Min(i,40),y=y,button="left",buttons=i==41?0:1,clickCount=1};
            await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",json.Serialize(payload));
            if(i==40)await Task.Delay(55);
            if(i==40)Trace(selector+" during "+await view.ExecuteScriptAsync("[document.body.classList.contains('is-resizing'),Math.round("+js+".left+"+js+".width/2)-"+x+"]"));
        }
        await Task.Delay(270);
        Trace(selector+" timing "+await view.ExecuteScriptAsync(@"(()=>{const s=window.dragStats;s.stop=true;
        return {dragMax:Math.max(...s.frames.slice(0,s.before)),releaseMax:Math.max(...s.frames.slice(s.before)),positions:s.positions.size,frames:s.frames.length,maxGap:Math.max(...s.frames),p95:s.frames.sort((a,b)=>a-b)[Math.floor(s.frames.length*.95)],ms:Math.round(performance.now()-s.start)}})()"));
        if(await view.ExecuteScriptAsync("window.dragStats.positions.size>=10 && !document.querySelector('.resize-preview')")!="true")Trace("drag failed "+selector);
        Trace(selector+" released "+await view.ExecuteScriptAsync("[document.body.classList.contains('is-resizing'),Math.round("+js+".left+"+js+".width/2)-"+x+"]"));
    }
    async Task Smoke(){
        await Task.Delay(900);
        if(id!=null)await view.ExecuteScriptAsync("document.querySelector('#preferences').click()");
        await view.ExecuteScriptAsync("document.querySelector('.update-open').click()");
        for(int retry=0;retry<30;retry++){
            await Task.Delay(100);
            if(await view.ExecuteScriptAsync("document.querySelector('#check').disabled")=="false")break;
        }
        Trace("update dialog "+await view.ExecuteScriptAsync("document.querySelector('#updates').open && !!document.querySelector('#installed').textContent && !document.querySelector('#check').disabled"));
        await view.ExecuteScriptAsync("document.querySelector('#dismiss').click();document.querySelector('#settings')?.close()");
        if(id==null){
            Open("TEST_KEY");
            await Task.Delay(18400);
        }else{
            if(WindowState!=FormWindowState.Normal)WindowState=FormWindowState.Normal;
            var prev=Size;
            int count=0;
            view.SizeChanged+=delegate{count++;};
            OnResizeBegin(EventArgs.Empty);
            for(int j=1;j<=40;j++)Size=new Size(prev.Width+j,prev.Height+j);
            int during=count;
            OnResizeEnd(EventArgs.Empty);
            Trace("native resize "+during+" "+count+" fit="+(view.Bounds==ClientRectangle));
            Size=prev;
            await view.ExecuteScriptAsync("document.querySelector('[data-mode=split].seg-btn').click()");
            await view.ExecuteScriptAsync(@"(()=>{
              const reader=document.querySelector('#reader-content'),ta=document.querySelector('textarea.source-textarea');
              const extra=document.createElement('div');extra.id='stress';
              for(let n=0;n<6;n++)for(const node of reader.children)extra.append(node.cloneNode(true));
              reader.append(extra);
              window.originalTex=ta.value;ta.value=ta.value.repeat(7);
            })()");
            Trace("stress "+await view.ExecuteScriptAsync("[document.querySelector('#reader-content').scrollHeight,document.querySelector('.source-textarea').value.length]"));
            await Task.Delay(350);
            await DragTest("pane-divider");
            await DragTest("split-handle");
            await view.ExecuteScriptAsync("document.querySelector('#stress').remove();document.querySelector('.source-textarea').value=window.originalTex");
            await view.ExecuteScriptAsync("document.querySelector('#pane-divider').dispatchEvent(new MouseEvent('dblclick'));document.querySelector('#right-pane').style.width=''");
            await view.ExecuteScriptAsync(File.ReadAllText(Path.Combine(app,"test-review.js")));
            for(int i=0;i<32;i++){
                await Task.Delay(400);
                var checks=await view.ExecuteScriptAsync("window.reviewTests");
                if(checks.Contains("PASS")||checks.Contains("Error")||i==31){Trace("review-test "+checks);break;}
            }
        }
        approved=true;
        Close();
    }
}
'@
$source.Replace("TEST_KEY",$key) | Set-Content build\ReviewTest.cs -Encoding utf8
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /win32manifest:app.manifest /win32icon:desktop.ico /platform:x64 /codepage:65001 /r:System.Web.Extensions.dll /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll /out:ReviewTest.exe build\ReviewTest.cs Updates.cs
if($LASTEXITCODE){throw 'test build failed'}
$p=Start-Process .\ReviewTest.exe -WindowStyle Hidden -PassThru
$p.WaitForExit(22000)
$results=Get-Content build/test/result.txt -Tail 75 -Encoding utf8 | Where-Object {$_ -like "* $key *"}
$results
if(-not (Get-Content build/test/result.txt -Tail 75 -Encoding utf8 | Where-Object {$_ -match '  update dialog true'})){throw 'Library update dialog failed'}
if($results -match 'drag failed'){throw 'Drag did not update continuously'}
if($p.HasExited){Move-Item -LiteralPath .\ReviewTest.exe -Destination build/ReviewTest.exe -Force}


foreach($expected in @('update dialog true','native resize 40 40 fit=True','pane-divider during [true,-40]','pane-divider released [false,-40]','split-handle during [true,-40]','split-handle released [false,-40]','"PASS"')){
    if(-not ($results -match ([regex]::Escape($expected).Replace('-40','-(39|40|41)')))){throw "Missing test result: $expected"}
}
