# AI 审读协议 · TeX Annotator Desktop

打开对应的 TeX 文件，点击“AI 审读”，可填写审读重点并复制指令。脚本会自动记录每次提交。来自 PDF 的请求请使用 PDF Annotator 生成的指令，仅修改批注明确指定的内容。

文件必须位于当前桌面版的项目目录内。助手只需读取指定文件并运行生成的命令。审读结束后，用户可以在软件里查看并逐条处理建议。

## 提交规则

1. 只读审读。通过本软件的 App/scripts/ai_annotate.py 写入建议。不得直接改写 TeX、审阅数据或任何历史版本。
2. 每项只处理一个问题，给出精确原文、起始行号、明确理由和可直接写入的完整 LaTeX。删除时省略建议文本。各项的作用范围应互不重叠。
3. 不提交单纯评价、表扬、问题、待办或模糊方向。尚无可靠修复的数学漏洞、文献问题和理论疑点请在聊天中单独说明。不要为凑齐建议而编造论证或引文。
4. 引用的片段应在指定行唯一匹配。多处重名时扩大原文范围，替换时一并保留上下文。插入操作按字面拼接，请自行写好空格、换行与标点。
5. 凡涉及数学公式，`quote` 与 `suggest` 必须保留完整的数学定界符（如 `$...$`、`\(...\)`、`\[...\]`、`$$...$$` 或完整的 `\begin{align*}...\end{align*}` 等环境标签），严禁截取公式内部片段而省略 `$`、`\(` 或环境标签，以确保审阅卡片与对比弹窗能通过 KaTeX 准确渲染且采纳后可无错编译。
6. 写入前后均运行指令中的 list 命令核对。batch 接收 UTF-8 JSON 数组，任一项无效时整批不提交。临时文件放在项目目录外。

## 字段示例

以下示例假定各片段确实位于所示行号。脚本接收 replace、delete、insert_before 和 insert_after。

~~~json
[
  {"line":12,"quote":"The results shows","action":"replace","suggest":"The results show","body":"主语为复数。"},
  {"line":23,"quote":"As already noted, ","action":"delete","body":"此处首次提出该命题。"},
  {"line":32,"quote":"The proof follows.","action":"insert_before","suggest":"Fix an arbitrary vertex. ","body":"在证明前引入下文使用的顶点。"},
  {"line":41,"quote":"\\end{proof}","action":"insert_after","suggest":"\n\n\\noindent The converse follows by symmetry.","body":"补充逆方向的理由。"}
]
~~~

建议的实际可行性及数学正确性由审读者核对。脚本检查结构、定位和实际改动。所有采纳、拒绝操作由用户在软件里决定。
