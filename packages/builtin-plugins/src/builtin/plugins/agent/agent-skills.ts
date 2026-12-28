const AGENT_SKILLS = [
    {
        name: "create_flowchart",
        description: "创建流程图、审批流程、BPMN 或架构图",
        tools: ["get_canvas_info", "ask_user", "insert_template", "batch_create_shapes", "connect_elements", "screenshot_check", "zoom_fit"],
        steps: [
            "基于本轮附带的实时快照理解已有内容与用户的业务步骤、分支和绘制范围；快照标记 truncated 或信息不足时再查询画布。关键内容缺失时单独调用 ask_user 确认，等待回答，不要立即绘制通用模板。",
            "明确需求后简短说明节点、关系和布局思路并继续执行；不要为非关键细节反复询问。",
            "默认按用户的实际内容定制流程；仅在用户明确要求模板，或已确认预设节点和关系符合需求时使用 insert_template，不要凭主题相近套用模板或编造模板名。",
            "同类节点优先 batch_create_shapes；按宽高留出间距，竖排设置 columns=1。",
            "只用创建结果中的文档 ID 调用 connect_elements，不要用名称、序号或普通箭头替代连接；工具结果会返回实际采用的 routeType。",
            "以工具返回与下一轮快照核对节点、连线和端点，调用 screenshot_check 做截图自校验；若报告存在空白、重叠或异常坐标，按报告中的文档 ID 修复后复查，最多两轮，最后 zoom_fit，且只报告工具实际完成的内容。",
        ],
    },
    {
        name: "edit_elements",
        description: "定位并修改文字、样式或选中的元素",
        tools: ["get_selection_info", "search_elements", "select_elements", "ask_user", "set_style", "modify_text"],
        steps: [
            "“选中的”先 get_selection_info，具名目标先 search_elements；本轮快照已列出且明确时直接复用其中的文档 ID。",
            "需要把具名目标变成当前选区时调用 select_elements；目标不唯一时 ask_user 确认，不要猜测；用稳定文档 ID 作为后续 ids。",
            "文字内容、字号、文字颜色用 modify_text；形状的填充、边框、位置、尺寸用 set_style。文本元素上 set_style 仅 fill（文字颜色）和 opacity 生效。",
            "一次调用只改一类属性：位置尺寸（x/y/width/height）与颜色样式分开调用，便于失败后定位。",
            "结果为 No visible change 表示值与当前相同或属性不适用，不要原样重复调用；按目标 ID 用 search_elements 或 get_selection_info 确认目标类型与当前值。",
            "Schema 校验失败时修正键和值，不要忽略未知参数或原样重复失败调用。",
        ],
    },
    {
        name: "layout_diagram",
        description: "检查重叠、整理布局和连接节点",
        tools: ["get_canvas_info", "search_elements", "ask_user", "set_style", "align", "distribute", "connect_elements", "screenshot_check"],
        steps: [
            "基于本轮快照中的位置与尺寸判断布局；快照 truncated 或需要精确坐标时再查询。布局方向不明确时 ask_user 提供横向、纵向等选项。",
            "使用宽高加间隔计算位置，不要将多个节点设置到同一坐标。",
            "set_style 的 x/y 是文档绝对坐标而非相对位移：批量平移时按每个目标的新坐标逐个设置，不要对多个 ids 传同一 x/y 造成重叠；只需对齐或等距分布时优先 align/distribute。",
            "align/distribute 操作当前选区，无法准确确定选区时不要调用。",
            "先移动节点再连接；connect_elements 自动计算最佳连接端点并沿用当前文档的默认 routeType，重叠报错时先修复位置。",
            "连接不保证避开其他所有节点；复杂分支需预留分支通道、调整位置，结束前调用 screenshot_check 核对渲染态重叠与空白，必要时查询，不要为简化布局改用不符合需求的模板。",
        ],
    },
    {
        name: "style_consistency",
        description: "统一改色、批量调整多个元素的外观",
        tools: ["get_canvas_info", "search_elements", "set_style", "modify_text", "ask_user"],
        steps: [
            "先 search_elements 按名称或关键词拿到全部目标 ID（本轮快照已清楚列出时直接复用），再一次性传入 ids 数组，不要逐个元素反复调用。",
            "颜色用 #rrggbb 或 CSS 颜色名；确认目标元素类型一致后统一设置。",
            "文字颜色必须用 modify_text 的 text_color，不要用 set_style。",
            "按工具返回与下一轮快照抽查 1-2 个目标确认生效，异常时再查询，再汇总报告。",
        ],
    },
    {
        name: "large_canvas",
        description: "节点或连线很多、快照被截断时的复杂画布定位与批量编辑",
        tools: ["get_canvas_info", "search_elements", "get_selection_info", "select_elements", "set_style", "modify_text", "delete_elements", "connect_elements", "screenshot_check"],
        steps: [
            "先看本轮快照的 nodeCount / edgeCount / nodeKinds / groups 与 truncated，判断画布规模和层级，不要凭前 24 个节点推断全貌。",
            "按已知文字、名称或 kind 用 search_elements 定位（省略 query 可按 offset/limit 分页遍历，limit 最高 200）；要遍历全部节点或连线时用 get_canvas_info 的 offset_nodes / offset_edges 配合返回的 nextOffsetNodes / nextOffsetEdges 逐页推进，不重复拉同一页。",
            "核对某批节点的连线关系时用 get_canvas_info 的 related_node_ids；核对指定节点属性时用 ids 精确取回，避免拉全量。",
            "把分页/搜索所得稳定文档 ID 汇总后批量调用 set_style / modify_text / delete_elements / connect_elements，一次操作尽量覆盖全部目标，减少工具轮次。",
            "修改后以工具返回与[任务检查点]中的已完成 ID / 锚点抽查结果，必要时按需调用 get_canvas_info 分页核对，并调用 screenshot_check 做最终渲染态自校验；有 error 级问题按报告中的 ID 修复后复查（最多两轮），不重复执行已成功的工具。",
        ],
    },
    {
        name: "safe_changes",
        description: "清空、删除、加载等高影响操作前的确认",
        tools: ["get_canvas_info", "get_selection_info", "ask_user", "delete", "delete_elements", "clear_canvas", "load_file", "undo"],
        steps: [
            "先明确操作范围；需求含糊或可能覆盖现有内容时，用 ask_user 提供继续和取消选项。",
            "ask_user 必须单独调用，不要与编辑工具放在同一批请求。",
            "用户取消或没有回答时，不得继续执行修改；确认只针对当前明确的操作范围。",
            "删除只操作实际选区；已知稳定文档 ID（包括单条连线 ID）时用 delete_elements 精确删除，不确定目标时询问而非扩展到整个画布。",
            "中断后以[任务检查点]与最新画布快照为准，已完成的修改不会自动回滚，续跑时只补做未完成步骤，不要盲目重复操作。",
        ],
    },
    {
        name: "insert_media",
        description: "按用户要求从本机选择并插入图片、视频或音频",
        tools: ["insert_image", "insert_video", "insert_audio", "get_canvas_info"],
        steps: [
            "仅在用户明确要求插入媒体时调用对应工具；工具会显示确认卡片并打开本机文件选择器。",
            "媒体文件由用户亲自选择并保存在当前文档资源中，不要要求用户把媒体内容发给模型，也不要声称已分析媒体内容。",
            "用户取消选择或导入失败时如实报告，不要重复打开选择器。",
            "按工具返回与下一轮快照确认节点数量和资源节点状态，异常时再查询，再报告结果。",
        ],
    },
    {
        name: "connector_layout",
        description: "批量创建连线或修正次优连接点、绕行路径",
        tools: ["connect_elements", "optimize_connectors", "get_canvas_info", "get_selection_info"],
        steps: [
            "连接节点优先用 connect_elements；程序化连线会保留 auto 端点，由运行时按真实布局择优。",
            "已有连线端点贴在次优边、横穿节点或互相压线时，用 optimize_connectors 只重算选中的连线，不要全局覆盖用户显式设置的端点。",
            "按工具返回与下一轮快照抽查连接线与端点状态，异常或需要精确端点时再查询，再报告结果。",
        ],
    },
] as const;

export function getAgentSkills() {
    return AGENT_SKILLS;
}
