// Both languages cross the wire. Keep the keys reversible so an open panel can
// switch languages without repeating a request (in particular, a write).
const messages = {
  // Remote calls
  '权限操作未确认，请核对当前权限。': 'Permission change unconfirmed. Check current permissions.',
  '未能确认会话状态，请刷新后核对。': 'Could not confirm chat status. Refresh and check again.',
  '未能确认历史操作结果，请先刷新本机历史。':
    'History operation unconfirmed. Refresh local history before continuing.',
  '未能核对投递状态，请先检查原会话。': 'Delivery status unconfirmed. Check the original chat first.',
  '会话操作未确认，请先核对时间线和轨迹。': 'Chat operation unconfirmed. Check the timeline and trace first.',
  '内核管理操作未确认，请先核对安装与账号状态。':
    'Kernel operation unconfirmed. Check installation and account status first.',
  '无法扫描本机程序，请检查目录权限后重新扫描。':
    'Cannot scan local programs. Check folder permissions and rescan.',
  '无法读取本轮用量，请稍后刷新。': 'Could not read turn usage. Refresh later.',
  '无法读取内核命令，请刷新命令列表。': 'Could not read kernel commands. Refresh the command list.',
  '无法读取宿主版本，请刷新后重试。': 'Could not read the DSH version. Refresh and try again.',
  '默认模型更改未确认，请先核对当前默认值。':
    'Default model change unconfirmed. Check the current default first.',
  '无法读取会话列表，请刷新后重试。': 'Could not load the chat list. Refresh and try again.',
  本机: 'Local',
  // History and live sessions
  '请先在 DSH 添加工作区': 'Add a workspace in DSH first.',
  部分本机记录无法读取: 'Some local records could not be read.',
  已达到本次扫描的记录上限: 'Scan limit reached.',
  'OpenCode 已达到扫描上限': 'OpenCode scan limit reached.',
  'OpenCode 本机数据库不可用': 'OpenCode local database unavailable.',
  '本机历史已变化，请刷新列表并重新预览': 'Local history changed. Refresh the list and preview again.',
  '请使用原内核和原工作区继续此会话。': 'Use the original kernel and workspace to continue this chat.',
  '历史摘录的接收方或工作区已变化，请返回本机历史重新选择。':
    'The recipient or workspace changed. Select the excerpt again from local history.',
  本机默认登录: 'Local sign-in',
  '对应的 DSH 会话已归档，请先在侧栏恢复': 'This DSH chat is archived. Restore it from the sidebar first.',
  '该历史已导入其他工作区，请从原工作区打开':
    'History already imported into another workspace. Open it there.',
  '所选模型已不可用，请重新选择': 'Selected model unavailable. Choose again.',
  当前内核或历史路径不支持原生续接: 'This kernel or history source does not support native resume.',
  '会话已绑定或仍由其他客户端占用。请先关闭原会话，或通过 @ 联系它。':
    'The chat is linked or still open in another client. Close it there first or contact it with @.',
  '宿主返回了不同的会话，请刷新后重试': 'DSH returned a different chat. Refresh and try again.',
  筛选或导入参数无效: 'Invalid history filters or import options.',
  '此会话正在打开，请稍后重新预览': 'This chat is opening. Preview again later.',
  '导入未完成，请检查内核连接和工作区后重试':
    'Import incomplete. Check the kernel connection and workspace before retrying.',
  '本机历史读取失败，请刷新后重试': 'Cannot read local history. Refresh and try again.',
  '收件人已变化、离线或选择已过期，未发送。请通过 @ 重新选择。':
    'Recipient changed, offline or expired. Message not sent. Choose again with @.',
  '未能确认回复，请先查看原会话。为避免重复操作，未自动重发。':
    'Reply unconfirmed. Check the original chat first. The message was not resent.',
  '本机会话请求无效。': 'Invalid local chat request.',
  '请在可用的 DSH 主会话中发送。': 'Send from an available main DSH chat.',
  '无法核对已绑定会话，请稍后重试。': 'Cannot verify linked chats. Try again later.',
  已绑定会话请从本机历史或侧栏打开: 'Open linked chats from local history or the sidebar.',
  '只支持纯文本，不能混入引用或委派。': 'Use plain text without chat references or delegations.',
  '正在等待该会话回复，请稍后再发。': 'Still waiting for this chat to reply. Send again later.',
  '等待中的消息或回执过多，请稍后重试或关闭已读回执。':
    'Too many pending messages or receipts. Try later or dismiss receipts you have read.',
  '无法保存回执，未投递。': 'Cannot save receipt. Message not delivered.',
  'Claude Code 原会话或收件地址已不可用，未发送。请重新选择。':
    'Claude Code chat or recipient unavailable. Message not sent. Choose again.',
  '尚未收到 Claude Code 的有效回复。请在原会话核对消息和审批状态，避免重复发送。':
    'No verified reply from Claude Code yet. Check messages and approvals in the original chat before resending.',
  'Claude Code 原会话拒绝接收这条消息。': 'The original Claude Code chat declined this message.',
  '原会话的消息审批已过期。请在 Claude Code 中核对。':
    'Message approval expired. Check the original chat in Claude Code.',
  '消息为空、已取消或包含保留的会话标记，未发送。':
    'Message empty, cancelled or contains a reserved chat marker. Message not sent.',
  'Codex 本机服务不可用': 'Local Codex service unavailable.',
  '未能确认 Codex 的最终回复。请在原会话核对，避免重复发送。':
    'Final Codex reply unconfirmed. Check the original chat before resending.',
  'Codex 原会话已不可用，消息未发出。请重新选择活跃会话。':
    'The original Codex chat is unavailable. Message not sent. Choose an active chat again.',
  '此版本 Codex 不支持原会话消息队列，消息未发出。':
    'This version of Codex cannot queue messages in the original chat. Message not sent.',
  '未找到 CLI，可先安装。': 'Command-line tool missing. You can install it first.',
  // Kernel management
  '内核配置无法读取。请修复原配置后重试。':
    'Cannot read kernel settings. Repair the original configuration before retrying.',
  '找不到内核账号。': 'Kernel account not found.',
  本机默认: 'Local default',
  '内核账号配置异常，已保留原数据。': 'Invalid kernel account settings. Original data kept.',
  '配置已变更，请刷新后重试。': 'Settings changed. Refresh and try again.',
  '账号已移除，请刷新后重试。': 'Account removed. Refresh and try again.',
  '请先选择其他默认账号。': 'Choose a different default account first.',
  '账号名称重复。': 'That account name is already in use.',
  'DNS 解析失败，请检查域名解析设置。': 'DNS lookup failed. Check DNS settings.',
  'TLS 连接失败，请检查证书和系统时间。': 'TLS connection failed. Check certificates and the system clock.',
  '连接被拒绝，请检查代理和防火墙。': 'Connection refused. Check the proxy and firewall.',
  '连接失败或超时，请检查网络和代理后重试。':
    'Connection failed or timed out. Check your network and proxy before retrying.',
  '内核拒绝认证。请修复此账号，再检查连接。':
    'The kernel rejected authentication. Fix the account and check the connection again.',
  '账号额度不足，请检查服务商用量或稍后重试。':
    'Account quota is low. Check usage with the provider or try again later.',
  '内核连接中断或超时，请检查网络和程序。':
    'Kernel connection lost or timed out. Check the network and installation.',
  '未找到内核程序，请检查安装。': 'Kernel program missing. Check the installation.',
  '接收方已变化或无法确认，请重新核对历史交接和权限。':
    'Recipient changed or could not be verified. Review history sharing and permissions.',
  '请检查账号的密钥来源，再重新提交。': 'Check where the account key comes from before submitting again.',
  '请在内核设置中登录该独立账号，草稿已保留。':
    'Sign in to this isolated account in kernel settings. Your draft was kept.',
  '请在内核设置中重新登录，草稿已保留。': 'Sign in again in kernel settings. Your draft was kept.',
  '内核不可用，请检查启用状态。': 'Kernel unavailable. Check that it is enabled.',
  '未找到 CLI，请先安装。': 'Install the missing command-line tool first.',
  '请在内核设置中登录。': 'Sign in through kernel settings.',
  '配置已变化。': 'Settings changed.',
  '连接服务尚未就绪，请稍后重试。': 'Connection service starting. Try again shortly.',
  '内核未能完成初始化，请检查安装和登录状态。':
    'Kernel initialization failed. Check the installation and sign-in status.',
  '无法写入插件配置。': 'Cannot write plugin settings.',
  '未找到可用的外部安装。': 'No usable external installation found.',
  '未核实目标模型。': 'Could not verify the target model.',
  '账号或安装状态已变化，请核对当前选择后重试。':
    'Account or installation changed. Review the current selection and try again.',
  '接收方已变化。': 'Recipient changed.',
  '托管程序缺失或不可执行，请修复托管程序。':
    'The managed program is missing or cannot run. Repair the installation.',
  '任务、审批和队列空闲后自动更新，可取消等待。':
    'Update scheduled once tasks, approvals and queues are idle. You can cancel the wait.',
  '安装或配置已变化，请重新检查。': 'Installation or settings changed. Check again.',
  '连接服务尚未就绪。': 'Connection service unavailable.',
  '新版本未通过连接兼容性检查，请检查网络和登录。原版本已保留。':
    'New version failed compatibility checks. Check your network and sign-in status. Previous version kept.',
  '已卸载托管程序，保留账户与历史。': 'Managed program removed. Accounts and history kept.',
  '安装验证通过，下次启动内核时生效。': 'Installation verified. Takes effect next time the kernel starts.',
  '托管变更已保存，请重启 DSH 刷新内核路径。': 'Changes saved. Restart DSH to refresh the kernel path.',
  'CLI 已安装，但自动注册失败，请在内核管理中启用。':
    'Command-line tool installed. Automatic registration failed. Enable it in kernel settings.',
  '请先确认改用外部安装。': 'Confirm switching to the external installation first.',
  '已配置 Kimi 密钥，未验证额度。': 'Kimi key configured. Quota unverified.',
  '请在 CC Switch 完成服务商切换，然后返回 DSH。':
    'Finish switching providers in CC Switch, then return to DSH.',
  '请在终端输入 /login，授权后返回 DSH。': 'Enter /login in the terminal. Return to DSH after authorization.',
  '请在终端选择服务商，授权后返回 DSH。':
    'Choose a provider in the terminal. Return to DSH after authorization.',
  '请在本机浏览器中完成授权。': 'Finish authorization in your local browser.',
  '授权未完成，请检查浏览器和网络后重试。':
    'Authorization incomplete. Check the browser and network before retrying.',
  '已结束授权流程。': 'Authorization flow ended.',
  '跟随本机 CLI 配置，未读取服务商密钥。': 'Using local command-line settings. Provider keys were not read.',
  '管理服务已停止。': 'Kernel management stopped.',
  '该内核正在执行操作，请稍候。': 'A kernel operation is in progress. Please wait.',
  '请检查账号和程序安装。': 'Check the account and installation.',
  '未找到宿主密钥变量，请先配置再验证。':
    'Key variable missing from the host. Configure it before verification.',
  '密钥来源未生效。': 'The selected key source did not take effect.',
  '未核实目标模型，已保留原账号设置。': 'Target model unverified. Original account settings kept.',
  '账号操作无效。': 'Invalid account operation.',
  '暂时无法验证账号，请检查安装。': 'Cannot verify this account right now. Check the installation.',
  '账号已变化，请重新检查。': 'Account changed. Check it again.',
  '内核未确认所选模型。': 'The kernel did not confirm the selected model.',
  '尚未验证账号，原默认账号已保留。': 'Account unverified. Previous default account kept.',
  '账号或配置已变更，未切换默认账号。': 'Account or settings changed. Default account unchanged.',
  '已取消。': 'Cancelled.',
  '无效的内核配置。': 'Invalid kernel settings.',
  '启动配置已变化，请刷新后重试。': 'Launch settings changed. Refresh and try again.',
  '请求无效，请检查账户名、模型和环境变量名。':
    'Invalid request. Check the account name, model and environment variable name.',
  '账户目录不可用。': 'Account folder unavailable.',
  '未找到原账户目录，请检查配置。': 'Original account folder missing. Check settings.',
  '只支持编辑 Kimi 模型与密钥来源。': 'Only the Kimi model and key source can be edited.',
  '账户名重复或数量已达上限。': 'Account name already used or account limit reached.',
  '原账户不可用，已停止切换以保护会话。':
    'Original account unavailable. Switch stopped to protect your chats.',
  '未找到有效的 Kimi 密钥，请检查环境变量或账户目录中的 kimi.key。':
    'No valid Kimi key found. Check the environment variable or kimi.key in the account folder.',
  '操作失败，请检查目录权限和本机环境后重试。':
    'Operation failed. Check folder permissions and local settings before retrying.',
  '管理目录或安装凭据异常，已停止操作并保留原文件。':
    'Could not verify the management folder or installation record. Operation stopped. Original files kept.',
  '另一处正在管理该内核，请刷新后重试。': 'Another window is managing this kernel. Refresh and try again.',
  '无法启动命令行工具，请检查可执行权限。': 'Cannot start the command-line tool. Check execute permissions.',
  '命令行操作超时，请检查网络或本机授权窗口后重试。':
    'Command timed out. Check the network or local authorization window before retrying.',
  'CLI 版本检查失败，请检查系统架构和二进制权限。':
    'Version check failed. Check system architecture and execute permissions.',
  '未能打开系统终端，请从终端登录后返回 DSH。':
    'Cannot open the system terminal. Sign in from a terminal and return to DSH.',
  'CLI 版本检查失败。': 'Command-line version check failed.',
  '此内核暂不支持当前系统或 CPU 架构。':
    'This kernel does not support this operating system or CPU architecture.',
  '无法验证托管安装目录，已保留原文件。':
    'Could not verify the managed installation folder. Original files kept.',
  'Antigravity CLI 需要 glibc 版本的 Linux。': 'Antigravity CLI requires Linux with glibc.',
  '无法获取 Google 发布清单，请检查网络后重试。':
    'Cannot fetch the Google release manifest. Check the network and try again.',
  'Google 发布清单校验失败。': 'Google release manifest verification failed.',
  '下载 Google 发布包失败。': 'Google release download failed.',
  '安装包体积超出限制。': 'Package exceeds the size limit.',
  '安装包 SHA-512 与官方清单不符，已停止安装。':
    'Package SHA-512 differs from the official manifest. Installation stopped.',
  '无法解压 Google 发布包。': 'Cannot extract the Google release.',
  '未找到 npm 或 pnpm。请安装 Node.js 并重启 DSH 后重试。':
    'npm and pnpm are unavailable. Install Node.js and restart DSH before retrying.',
  '磁盘空间不足，请清理后重试。': 'Disk full. Free space and try again.',
  '缺少安装目录或缓存目录权限。': 'Access denied to the installation or cache folder.',
  '连接软件源失败，请检查网络或代理设置。': 'Cannot reach the package registry. Check the network and proxy.',
  '软件包安装失败，请检查 npm 软件源、系统兼容性和磁盘空间。':
    'Package installation failed. Check the npm registry, system compatibility and disk space.',
  '仅能安装缺失的 CLI，更新与卸载仅限 Bridge 托管安装。':
    'Only missing programs can be installed. Updates and removal require a Bridge-managed installation.',
  '没有可用的回退版本。': 'No previous version to restore.',
  '已发现外部安装，取消托管。': 'External installation detected. Managed installation cancelled.',
  '无法下载或验证 Google 发布包，请检查网络连接。':
    'Cannot download or verify the Google release. Check your connection.',
  '内核已切换。旧版本目录被占用或归属已变化，保留原文件。':
    'Kernel switched. Old version folder busy or ownership changed. Previous files kept.',
  '外部内核自动检查失败，请检查配置写入权限并重新扫描。':
    'Automatic kernel check failed. Check write access to settings and rescan.',
  '无法保存工具轨迹。': 'Could not save the tool trace.',
  '工具活动监听器出错。': 'Tool activity listener failed.',
  '本轮用量未能保存。': 'Could not save usage for this turn.',
  '接续目标已改变，请切回原内核和模型，或在原会话重新发起交接。':
    'The handoff destination changed. Restore the original kernel and model or start a new handoff from the original chat.',
  已将对话摘录加入请求: 'Chat excerpt included in this request',
  '需要工作区所有者权限。': 'Workspace owner required',
  // Chat and delivery
  '未能切换自定义程序，请核对当前设置后重试。':
    'Could not change the custom program. Check the current settings and try again.',
  '请等待正在运行的会话和审批结束后再操作。': 'Wait for running chats and approvals to finish.',
  '账号或配置已变更，请核对后重试。': 'The account or settings changed. Review them and try again.',
  '未能启用此配置。请检查配置 ID 和写入权限。原绑定已保留。':
    'Could not enable this configuration. Check the name and write access. The previous connection was kept.',
  '未能检查上下文预算，请手动确认压缩状态。': 'Could not check the context budget. Check compaction status.',
  '队列已暂停。请核对接收方后继续。': 'Queue paused. Verify the recipient before continuing.',
  '请在队列中单独继续切换账号后的消息。':
    'Resume the message separately in the queue after changing accounts.',
  '队列已暂停，请核对接收账号、所选模型和权限。':
    'Queue paused. Check the receiving account, selected model and permissions.',
  '内核命令请单独发送，不能混入插话或其他请求。':
    'Send kernel commands separately from follow-ups or other requests.',
  '请将模型委派单独发送，不能混入命令或插话。':
    'Submit the delegation separately from commands and follow-ups.',
  '内核命令内容或附件已变化，请取回后重新选择。':
    'The command or its attachments changed. Retrieve the draft and select the command again.',
  '命令目标已变化，请重新选择。': 'The command destination changed. Select it again.',
  '队列已暂停。接收方、模型或授权已变化，请核对后继续，或取回待发消息。':
    'Queue paused. The recipient, model or authorization changed. Review before continuing or retrieve the queued message.',
  '请先打开工作区会话。': 'Open a chat in a workspace first.',
  '任务已变化，请重新核对。': 'The task changed. Review it again.',
  '已复核。可以继续队列或发送新消息。': 'Reviewed. You can resume the queue or send a new message.',
  '上次请求结果未确认。请先检查轨迹和原线程，避免重复执行。':
    'The last request is unconfirmed. Check the trace and original thread to avoid repeating work.',
  '已停止。停止不会撤销已写入的文件，请另核对工具和子任务。':
    'Stopped. Files already written are unchanged. Check tools and subtasks separately.',
  '已请求停止，等待内核确认。': 'Stop requested. Waiting for the kernel to confirm.',
  '内核已完成本轮。': 'The kernel finished this turn.',
  '请求结果未确认，请先核对原线程和轨迹。': 'Request unconfirmed. Check the original thread and trace first.',
  '当前轮内核已接收。': 'The kernel received this turn.',
  '等待内核确认。': 'Waiting for the kernel to confirm.',
  队列暂停: 'Queue paused',
  已排队: 'Queued',
  '同名技能无法指定来源，请先在内核中停用重复项。': 'Multiple skills share this name. Disable duplicates in the kernel before sending.',
  '内核命令或连接已变化，请重新选择。': 'The kernel command or connection changed. Select the command again.',
  '当前内核压缩不接受参数或附件，请移除后重试。':
    'This kernel does not accept arguments or attachments for compaction. Remove them and try again.',
  '上传已失效，请重新上传附件后发送。': 'The upload expired. Upload the attachment again before sending.',
  '内核命令不能带上传文件，请移除文件后重试。': 'Remove uploaded files before sending a kernel command.',
  '工作区无法访问上传副本，请移除文件或改用可访问的路径。':
    'This workspace cannot access the uploaded copy. Remove it or use an accessible path.',
  '所选模型或内核不支持此图片，请改选模型或移除图片。':
    'The model or kernel does not support this image. Choose another model or remove the image.',
  '接收方已变化，请重新核对。': 'The recipient changed. Verify it again.',
  '已排队。图片作为模型输入，上传文件提供只读副本路径。原路径仅作引用，工具是否读取请查看轨迹。':
    'Queued. Images go to the model. Uploads provide paths to read-only copies. Original paths are references. Check the trace for actual reads.',
  '上次请求结果未确认。请先核对原线程和轨迹。':
    'The last request is unconfirmed. Check the original thread and trace first.',
  '请在队列中单独发送已确认交接的消息。': 'Send the approved handoff message separately from the queue.',
  '请先打开工作区主会话。': 'Open a main workspace chat first.',
  '请先选择主会话内核。': 'Select a kernel for the main chat first.',
  '停止后队列已暂停。请先继续或清空队列，草稿已保留。':
    'Queue paused after stopping. Resume or clear it first. Your draft was kept.',
  '上次请求结果未确认。请先核对原线程和轨迹，草稿已保留。':
    'The last request is unconfirmed. Check the original thread and trace. Your draft was kept.',
  '接收账号已变化，请在切换后重新选择内核命令。':
    'The receiving account changed. Select the kernel command again after switching.',
  '请先用原消息完成交接，再发送内核命令。':
    'Complete the handoff with the original message before sending a kernel command.',
  '接收方不同或无法核对，保留原队列。':
    'The recipient differs or could not be verified. The queue is unchanged.',
  '内核暂不支持实时插话或正在等待答复，已排队，当前任务继续运行。':
    'The kernel cannot take a live follow-up now or is waiting for a reply. Message queued. The current task continues.',
  '已提交插话，等待内核确认。': 'Follow-up submitted. Waiting for the kernel to confirm.',
  '历史、接收方或占用状态已变化，草稿已保留。请从本机历史重新核对。':
    'History, recipient or session activity changed. Your draft was kept. Check local history again.',
  '分支接收方已改变，请返回父会话重新选择。':
    'The branch recipient changed. Choose again in the parent chat.',
  '前序对话已变化或不可读，请返回父会话重新选择。':
    'Earlier messages changed or cannot be read. Choose again in the parent chat.',
  '无法确认所选推理强度，草稿已保留。请重新选择或恢复默认。':
    'Could not confirm reasoning effort. Your draft was kept. Select it again or restore the default.',
  '选择已变化，草稿已保留。': 'The selection changed. Your draft was kept.',
  '无法确认账号，请在管理页重新选择。': 'Could not verify the account. Choose it again in kernel settings.',
  '默认账号不可用，请在「设置 → Agent 内核」中登录或更换账号。':
    'The default account is unavailable. Sign in or change accounts in kernel settings.',
  '请重新提交消息以确认本次授权。': 'Submit the message again to authorize this request.',
  '所选模型暂不可用，草稿已保留。请改选模型或检查登录。':
    'The selected model is unavailable. Your draft was kept. Choose another model or check sign-in.',
  '账号或模型已经变化，请重新确认。': 'The account or model changed. Confirm again.',
  '默认账号已变化，请重新核对。': 'The default account changed. Check it again.',
  '接收账号已变化，请重新选择。': 'The receiving account changed. Select it again.',
  '交接范围已变化，请重新核对。': 'The handoff scope changed. Review it again.',
  '该账号只支持单次授权。': 'This account only supports one-time authorization.',
  '所选模型在目标账号下不可用。请改选模型。':
    'This model is unavailable for the target account. Choose another model.',
  '排队期间历史已变化，请重新确认。': 'History changed while queued. Confirm again.',
  '当前会话无法切换内核。可另开分支。': 'This chat cannot switch kernels. Create a branch instead.',
  '会话正在切换或派生，请稍候。': 'A switch or branch is in progress. Please wait.',
  '请在会话空闲时重新选择目标内核。': 'Select the target kernel again when the chat is idle.',
  '目标账号的旧线程使用其他模型，草稿已保留。请改选原模型或另开会话。':
    'The target account’s saved thread uses a different model. Your draft was kept. Select the original model or start a new chat.',
  '目标账号无法使用已选模型，草稿已保留。请改选模型或检查登录。':
    'The target account cannot use this model. Your draft was kept. Choose another model or check sign-in.',
  '会话已变化，请重新选择内核。': 'The chat changed. Select the kernel again.',
  '历史或绑定已变化，请重新选择内核。': 'History or the connection changed. Select the kernel again.',
  '原模型暂不可用，请检查内核或派生新会话。':
    'The original model is unavailable. Check the kernel or branch into a new chat.',
  '请等待子代理完成或停止后再切换。': 'Wait for subagents to finish or stop before switching.',
  '切换未完成，请检查原内核、工作目录和目标模型。':
    'Switch incomplete. Check the original kernel, working directory and target model.',
  请先打开工作区会话: 'Open a workspace chat first.',
  请先选择内核和模型: 'Select a kernel and model first.',
  当前会话不支持本机原生历史: 'Local native history is unavailable for this chat.',
  '内核绑定已更改，请重新打开会话': 'The kernel binding changed. Reopen this chat.',
  首条消息建立原生会话后即可查看: 'Available after the first message creates a native thread.',
  '无法确认原生会话绑定，请重新连接': 'Could not verify the native thread. Reconnect to it.',
  会话已关闭: 'Chat closed.',
  自定义内核仅显示已确认的分支位置: 'Custom kernels only show verified branch points.',
  暂时无法读取原生记录: 'Native records are temporarily unavailable.',
  发送首条消息时恢复原生会话: 'The first message will resume the native thread.',
  请先恢复原会话连接: 'Reconnect to the original chat first.',
  '原分支已变更，请查看时间线': 'The original branch changed. Check the timeline.',
  '此处没有可验证的原生分支位置，请重新选择已完成的回复':
    'No verified native branch point here. Select a completed reply again.',
  请等待会话空闲后再创建分支: 'Wait for the chat to become idle before branching.',
  当前内核无法在此位置创建原生分支: 'This kernel cannot create a native branch here.',
  请先等待子代理完成: 'Wait for the subagents to finish.',
  '原会话已变化，请重新选择回复': 'The original chat changed. Select a reply again.',
  '原生分支登记失败，原会话已保留': 'Could not register the native branch. The original chat was kept.',
  '已保留原会话，首条新消息将从所选位置创建原生分支':
    'Original chat kept. The first new message will create a native branch at the selected point.',
  '无法读取交接授权。': 'Could not read handoff permissions.',
  '请等待主会话空闲。': 'Wait for the main chat to become idle.',
  '请先确认目标内核。': 'Confirm the target kernel first.',
  '模型已不可用，请改选模型。': 'This model is unavailable. Choose another model.',
  '会话已变更。请重新选择。': 'The chat changed. Choose again.',
  '此模型需要另开会话。': 'This model requires a new chat.',
  '此会话暂时无法切换模型。请检查任务状态或另开分支。':
    'Cannot switch models now. Check the task status or create a branch.',
  '保存未确认，请检查会话当前的模型。': 'Save unconfirmed. Check the current model in this chat.',
  请先选择工作区中的主会话: 'Select a main workspace chat first.',
  '请等待委派完成，核对汇总状态。': 'Wait for delegation to finish and check the summary status.',
  当前宿主未提供可指定模型的子代理: 'This host does not offer subagents with a selectable model.',
  '会话已归档、为空或不可用': 'This chat is archived, empty or unavailable.',
  '无法读取处理时快照，请选择固定引文。': 'Cannot read a snapshot at processing time. Choose a fixed quote.',
  '项目或接收方已改变，请重新选择引用。': 'The project or recipient changed. Select the reference again.',
  '待处理引用过多，请稍后重试。': 'Too many pending references. Try again later.',
  '部分前序内容不可读取，来源已归档、移动或改写。':
    'Some earlier messages are unavailable because the source was archived, moved or changed.',
  '目标模型不可用，请刷新': 'The target model is unavailable. Refresh the list.',
  当前宿主未提供可指定模型的原生子代理: 'This host does not offer native subagents with a selectable model.',
  '待发送的委派太多，请稍后再试': 'Too many pending delegations. Try again later.',
  '分支参数已更改，请重新选择': 'Branch settings changed. Choose again.',
  请等原会话空闲且有可交接的消息: 'Wait until the original chat is idle and has messages to transfer.',
  '请重新确认工作区。': 'Confirm the workspace again.',
  '此处已无法接续，请重新选择消息': 'Cannot continue from here. Select a message again.',
  '原会话已移动，交接已取消': 'Original chat moved. Handoff cancelled.',
  '前序内容已变化或不可访问，请先检查时间线。':
    'Earlier messages changed or are inaccessible. Check the timeline first.',
  '历史或接收方已改变，请重新核对分支。': 'History or recipient changed. Review the branch again.',
  '未能记录交接，原会话已保留': 'Could not record the handoff. The original chat was kept.',
  '会话操作未完成，请检查会话状态和模型连接后重试':
    'Chat operation incomplete. Check chat status and the model connection before retrying.',
  '切换时确认的历史已变化，请重新选择内核。':
    'The history approved for transfer changed. Select the kernel again.',
  '交接来源已变化或不可访问，请返回原会话确认。':
    'The handoff source changed or is inaccessible. Check the original chat.',
  '交接范围已变化，请重新预览。': 'Handoff scope changed. Preview it again.',
  '请取回会话引用单独排队发送，或改用固定引文。':
    'Retrieve the chat reference and queue it separately, or use a fixed quote.',
  '请单独引用最多三条会话，或改用固定引文。':
    'Reference up to three chats in a separate message or use a fixed quote.',
  '引用已失效或接收方已改变，请重新选择。': 'The reference expired or the recipient changed. Choose again.',
  '来源已移动、归档或无法读取，请改用固定引文。':
    'The source moved, was archived or cannot be read. Use a fixed quote.',
  '无法读取引用内容，请改用固定引文。': 'Cannot read the reference. Use a fixed quote.',
  '委派回执或汇总目标已变化，请重新选择。': 'The delegation receipt or summary target changed. Choose again.',
  '仅重试汇总 · 未重新委派': 'Retrying summary only · No new delegation',
  '委派目标、账号或工作区已变化，请重新选择模型。':
    'The delegation target, account or workspace changed. Select a model again.',
  外部内核: 'External kernel',
  跟随内核默认: 'Use kernel default',
  '无法确认受委派内核能执行主会话的只读或规划限制。请在当前内核完成此任务。':
    'Cannot verify that the delegated kernel enforces read-only or plan restrictions. Complete this task in the current kernel.',
  '一次最多委派四个模型，请重新选择。': 'Choose up to four models per delegation.',
  '委派已过期，请重新选择模型。': 'The delegation expired. Select a model again.',
  '一次最多委派四份任务，请重新选择。': 'Select up to four tasks per delegation.',
  '无法从此会话发起委派。': 'Cannot delegate from this chat.',
  '委派仅接收本条纯文本任务，请移除附件、会话引用或命令，单独排队发送。':
    'Delegation accepts one plain-text task. Remove attachments, chat references and commands and queue it separately.',
  '请重新选择，一次最多委派四份任务。': 'Choose again with no more than four delegated tasks.',
  '无法核验内核绑定，请检查原会话连接后重试。':
    'Could not verify the kernel binding. Check the original chat connection and try again.',
  '请等待回复、工具、审批和子代理结束后再切换。':
    'Finish replies, tools, approvals and subagents before switching.',
  '请先在原内核中核对未确认的操作，并完成恢复。':
    'Check unconfirmed actions in the original kernel and complete recovery first.',
  '内核启动配置已改变，请先恢复原来的账号和启动配置。':
    'The kernel launch settings changed. Restore the original account and launch settings first.',
  '请先选回上次使用的内核。': 'Select the last kernel used in this chat first.',
  '请先完成原内核的首次连接。': 'Complete the first connection to the original kernel.',
  '本轮还有其他人工输入，需核对结果': 'Another person added input during this turn. Check the result.',
  '原会话被其他 Codex 客户端占用，消息未发送。请在那边关闭这条会话后重试。':
    'Another Codex client holds this chat. Message unsent. Close the chat there before retrying.',
  '无法使用原 Codex 服务商，消息未发送。请核对原会话的服务商配置及策略。':
    'Original Codex provider unavailable. Message unsent. Check provider settings and policies in the original chat.',
  'Claude Code 未登录，消息未发送。请登录或配置 API 后重发。':
    'Claude Code is signed out. Message unsent. Sign in or configure API access before sending again.',
  '请先完成登录。如有「恢复选项」，请重新连接原会话并核对上次结果。':
    'Sign in first. If recovery options are available, reconnect to the original chat and check the last result.',
  '请打开「恢复选项」，重新连接原会话并核对上次结果。':
    'Open recovery options, reconnect to the original chat and check the last result.',
  '原生会话已中止本轮操作。': 'The native thread stopped this turn.',
  '原生回合执行失败，请查看原生对话。': 'The native turn failed. Check the original conversation.',
  '无法核对本轮工具授权，请查看原生对话。':
    'Could not verify tool authorization. Check the original conversation.',
  '本轮有操作未获批准，请核对原生对话。': 'An action was not approved. Check the original conversation.',
  '请启用 Agent Bridge 并检查内核配置': 'Enable Agent Bridge and check kernel settings.',
  '外部内核未连接，请检查 Agent Bridge': 'External kernel disconnected. Check Agent Bridge.',
  工作区不存在: 'Workspace unavailable.',
  '请先连接对应的 Agent Bridge 内核': 'Connect the corresponding kernel in Agent Bridge first.',
  '此内核没有可用模型，请检查内核连接和登录状态':
    'No models are available. Check the kernel connection and sign-in status.',
  '外部内核已断开，请重新连接': 'External kernel disconnected. Reconnect to continue.',
  会话已归档: 'Chat archived.',
  缺少有效参数: 'Missing or invalid parameters.',
  '模型已不可用，请刷新后重试': 'This model is no longer available. Refresh and try again.',
  '宿主未应用更改，请检查配置写入权限并刷新':
    'DSH did not apply the change. Check write access to settings and refresh.',
  已保存新会话默认内核和模型: 'Saved the default kernel and model for new chats.',
  '无法保存，请检查模型可用性和宿主配置权限':
    'Could not confirm the save. Check the current default, model availability and write access to DSH settings.',
  '无法确认操作结果。请先核对当前状态，再决定是否重试。':
    'The outcome is unknown. Check the current state before retrying.',
}
const english = new Map(Object.entries(messages))
const chinese = new Map([...english].map(([zh, en]) => [en, zh]))

// Exception text is not an argument source. A dependency could throw a
// string with the same shape as a Bridge diagnostic.
export function failureFeedback(error: unknown, zh: boolean) {
  const message = error instanceof Error ? error.message : ''
  return feedback(
    english.has(message) || chinese.has(message)
      ? message
      : '无法确认操作结果。请先核对当前状态，再决定是否重试。',
    zh,
  )
}

// Use only for Bridge-owned status fields. Never pass user, tool or model text.
export function feedback(message: string, zh: boolean): string {
  if (!message) return ''
  const key = chinese.get(message) ?? message
  if (english.has(key)) return zh ? key : english.get(key)!
  const transfer =
    /^(?:已将对话摘录加入请求 · 接收配置 |Chat excerpt included · Recipient )([a-zA-Z0-9_.-]{1,6})$/.exec(
      message,
    )
  if (transfer)
    return (zh ? '已将对话摘录加入请求 · 接收配置 ' : 'Chat excerpt included · Recipient ') + transfer[1]
  const queued = /^(.{0,256}?)(队列暂停|已排队|Queue paused|Queued) · (\d+)$/.exec(message)
  if (queued) {
    const status = feedback(queued[1]!.trim(), zh)
    return [status, feedback(queued[2]!, zh) + ' · ' + queued[3]].filter(Boolean).join(zh ? '' : ' ')
  }
  const dynamic = message.length <= 512 ? (diagnostic(message, zh) ?? registration(message, zh)) : undefined
  return (
    dynamic ?? warnings(message, zh) ?? feedback('无法确认操作结果。请先核对当前状态，再决定是否重试。', zh)
  )
}

// Only match bounded arguments produced by Bridge. In particular a server
// response body, URL, secret or filesystem path is never a diagnostic detail.
const origin =
  /^(api\.kimi\.(?:ai|com)|api\.anthropic\.com|auth\.openai\.com|opencode\.ai|pi\.dev|antigravity\.google) /
function diagnostic(value: string, zh: boolean) {
  const host = value.match(origin)?.[0]
  if (host) {
    const body = value.slice(host.length)
    const ok =
      /^(?:可达，HTTP (\d{3})。仅检查网络，未发送凭据。|is reachable \(HTTP (\d{3})\)\. Network only, no credentials sent\.)/.exec(
        body,
      )
    const fail =
      /^(?:返回 HTTP (\d{3})，请检查代理或稍后重试。|returned HTTP (\d{3})\. Check the proxy or try later\.)/.exec(
        body,
      )
    const result = ok ?? fail
    if (result) {
      const status = result[1] ?? result[2]
      const prefix = ok
        ? zh
          ? '可达，HTTP ' + status + '。仅检查网络，未发送凭据。'
          : 'is reachable (HTTP ' + status + '). Network only, no credentials sent.'
        : zh
          ? '返回 HTTP ' + status + '，请检查代理或稍后重试。'
          : 'returned HTTP ' + status + '. Check the proxy or try later.'
      return host + prefix + suffix(body.slice(result[0].length), zh)
    }
    return host + feedback(body, zh)
  }
  const key =
    /^(?:请设置 (KIMI_(?:[A-Z0-9_]+_)?API_KEY) 或在账户目录中放置 kimi\.key。|Set (KIMI_(?:[A-Z0-9_]+_)?API_KEY) or put kimi\.key in the account folder\.)$/.exec(
      value,
    )
  if (key) {
    const name = key[1] ?? key[2]
    return zh
      ? '请设置 ' + name + ' 或在账户目录中放置 kimi.key。'
      : 'Set ' + name + ' or put kimi.key in the account folder.'
  }

  for (const item of [
    'DNS 解析失败，请检查域名解析设置。',
    'TLS 连接失败，请检查证书和系统时间。',
    '连接被拒绝，请检查代理和防火墙。',
    '连接失败或超时，请检查网络和代理后重试。',
    '托管程序缺失或不可执行，请修复托管程序。',
  ]) {
    const en = english.get(item)!
    const start = value.startsWith(item) ? item : value.startsWith(en) ? en : undefined
    if (start) return (zh ? item : en) + suffix(value.slice(start.length), zh)
  }
}

function suffix(rest: string, zh: boolean): string {
  return rest.trim() ? (zh ? '' : ' ') + feedback(rest.trim(), zh) : ''
}

function registration(value: string, zh: boolean) {
  const invalid =
    /^(\d+) (?:项配置无效，已暂停。请修复启动命令和参数。|invalid configurations? paused\. Check launch commands and arguments\.)/.exec(
      value,
    )
  if (invalid) {
    const prefix =
      invalid[1] +
      (zh
        ? ' 项配置无效，已暂停。请修复启动命令和参数。'
        : ` invalid configuration${invalid[1] === '1' ? '' : 's'} paused. Check launch commands and arguments.`)
    return prefix + suffix(value.slice(invalid[0].length), zh)
  }
  const occupied =
    /^(.{1,97}) (?:的注册名已被占用。请重新创建冲突的配置或停用占用该名称的插件。|already in use\. Recreate the conflicting configuration or disable the other plugin\.)$/.exec(
      value,
    )
  if (occupied) {
    const names = occupied[1]!
    const custom =
      /[\p{C}/\\@=:]|sk-|gh[pousr]_|AKIA|eyJ[\w-]+\./iu.test(names) ||
      names === '自定义内核' ||
      names === 'Custom kernel'
    return (
      (custom ? (zh ? '自定义内核' : 'Custom kernel') : names) +
      (zh
        ? ' 的注册名已被占用。请重新创建冲突的配置或停用占用该名称的插件。'
        : ' already in use. Recreate the conflicting configuration or disable the other plugin.')
    )
  }
}

function warnings(value: string, zh: boolean) {
  const label = /^([\p{L}\p{N} ._-]{1,32}) (?:来源不可用|source unavailable)$/u.exec(value)
  if (label) return sourceName(label[1]!, zh) + (zh ? ' 来源不可用' : ' source unavailable')
  const live =
    /^(Claude Code|Codex|Claude Code、Codex|Claude Code and Codex) (?:活跃会话不可用|live chats unavailable)$/.exec(
      value,
    )
  if (live)
    return (
      live[1]!.replace(zh ? ' and ' : '、', zh ? '、' : ' and ') +
      (zh ? ' 活跃会话不可用' : ' live chats unavailable')
    )
  const parts = value.split(' · ')
  if (parts.length < 2) return
  const output: string[] = []
  for (const [index, part] of parts.entries()) {
    if (/^(?:claude|codex|pi|opencode)$/i.test(part) && index > 0 && incomplete(parts[index - 1]!)) {
      output.push(part)
    } else if (incomplete(part)) {
      output.push(
        zh ? '部分记录不完整或超出读取上限' : 'Some records are incomplete or exceed the read limit',
      )
    } else if (/^[\p{L}\p{N} ._-]{1,32}$/u.test(part) && historyIssue(parts[index + 1])) {
      output.push(sourceName(part, zh))
    } else {
      output.push(feedback(part, zh))
    }
  }
  return output.join(' · ')
}

function incomplete(value: string) {
  return (
    value === '部分记录不完整或超出读取上限' ||
    value === 'Some records are incomplete or exceed the read limit'
  )
}

function historyIssue(value?: string) {
  return (
    !!value &&
    (incomplete(value) ||
      [
        '请先在 DSH 添加工作区',
        '部分本机记录无法读取',
        '已达到本次扫描的记录上限',
        'OpenCode 已达到扫描上限',
        'OpenCode 本机数据库不可用',
      ].includes(chinese.get(value) ?? value))
  )
}
function sourceName(name: string, zh: boolean) {
  if (/^(?:sk-|gh[pousr]_|AKIA|eyJ[\w-]+\.)/i.test(name)) return zh ? '账号' : 'Account'
  return name === '本机' || name === 'Local' ? feedback('本机', zh) : name
}
