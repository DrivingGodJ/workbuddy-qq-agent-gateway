import AppKit
import SwiftUI

struct GatewayExtension: Codable, Identifiable, Sendable {
    var kind: String
    var name: String
    var detail: String?
    var revision: String?
    var enabled: Bool?
    var scope: String?
    var targets: [String]?
    var approval: String?
    var action: String?
    var source: String?
    var id: String { kind + ":" + name }

    func includes(_ id: String) -> Bool {
        if scope == "all" { return true }
        return (targets ?? []).contains(id) == (scope == "include")
    }
}

struct ExtensionLibrary: Decodable, Sendable {
    struct Destination: Decodable, Identifiable, Sendable {
        var id: String
        var label: String
    }
    let root: String
    let items: [GatewayExtension]
    let available: [GatewayExtension]
    let targets: [Destination]
}

struct ExtensionsTab: View {
    @Bindable var appState: AppState
    @State private var library: ExtensionLibrary?
    @State private var kind = "skill"
    @State private var destination = ""
    @State private var name = ""
    @State private var source = ""
    @State private var status = ""
    @State private var problem = false
    @State private var loading = false
    @State private var removing: GatewayExtension?
    @State private var importing = false
    @State private var updating: GatewayExtension?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("扩展管理").font(.title2.bold())
                Spacer()
                if loading { ProgressView().controlSize(.small) }
                Button("刷新", systemImage: "arrow.clockwise") { run() }
            }
            Picker("管理方式", selection: $kind) {
                Text("Skills").tag("skill")
                Text("MCP").tag("mcp")
                Text("按会话").tag("targets")
            }.labelsHidden().pickerStyle(.segmented)
            if !status.isEmpty {
                Text(status).font(.callout).foregroundStyle(problem ? Color.red : Color.secondary)
            }
            Form {
                if let library {
                    if kind == "targets" {
                        targetView(library)
                    } else {
                        let items = library.items.filter { $0.kind == kind }
                        Section {
                            DisclosureGroup(updating == nil ? "安装扩展" : "更新 " + name, isExpanded: $importing) {
                                installer(library)
                            }
                        } footer: {
                            Text(library.root).textSelection(.enabled).font(.caption)
                        }
                        Section("已安装 · \(items.count)") {
                            if items.isEmpty { Text("暂无扩展，可从上方导入。").foregroundStyle(.secondary) }
                            ForEach(items) { item in
                                ExtensionEditor(item: item, destinations: library.targets, save: { run($0) },
                                    update: { updating = item; name = item.name; source = ""; importing = true },
                                    remove: { removing = item })
                                .id(item.revision)
                            }
                        }
                    }
                }
            }.formStyle(.grouped)
        }
        .padding(16)
        .disabled(loading)
        .task { selectRequestedTarget(); await load(nil) }
        .onChange(of: appState.extensionTarget) { _, _ in selectRequestedTarget() }
        .onChange(of: kind) { _, _ in reset() }
        .alert("删除扩展「\(removing?.name ?? "")」？", isPresented: Binding(
            get: { removing != nil }, set: { if !$0 { removing = nil } }
        ), presenting: removing) { item in
            Button("取消", role: .cancel) {}
            Button("删除扩展", role: .destructive) {
                var command = item
                command.action = "remove"
                run(command)
            }
        } message: { _ in Text("将删除网关副本及所有会话授权，保留原始来源。下一轮生效。") }
    }

    private func selectRequestedTarget() {
        guard let target = appState.extensionTarget else { return }
        destination = target
        kind = "targets"
        appState.extensionTarget = nil
    }

    @ViewBuilder private func installer(_ library: ExtensionLibrary) -> some View {
        HStack {
            Menu("从本机导入") {
                ForEach(library.available.filter { $0.kind == kind && (updating == nil || $0.name == name) }, id: \.source) { entry in
                    Button(entry.source ?? entry.name) { name = entry.name; source = entry.source ?? "" }
                }
            }
            Button("选取文件或目录…") {
                let panel = NSOpenPanel()
                panel.canChooseDirectories = true
                panel.canChooseFiles = true
                if panel.runModal() == .OK, let url = panel.url { source = url.path }
            }
        }
        TextField("名称", text: $name, prompt: Text("可从来源推断")).disabled(updating != nil)
        TextField("来源", text: $source, prompt: Text("本机路径、GitHub 或 MCP JSON"), axis: .vertical)
            .lineLimit(1...5)
        Text("仅安装可信来源。新装默认仅 OWNER 私聊，更新保留原授权。").font(.caption).foregroundStyle(.secondary)
        HStack {
            Button(updating == nil ? "安装" : "确认更新") {
                var command = updating ?? GatewayExtension(kind: kind, name: name.trimmingCharacters(in: .whitespacesAndNewlines))
                command.action = updating == nil ? "install" : "update"
                command.source = source
                run(command)
            }.buttonStyle(.borderedProminent).disabled(source.isEmpty)
            Button("取消") { reset() }
        }
    }

    @ViewBuilder private func targetView(_ library: ExtensionLibrary) -> some View {
        Section {
            Picker("会话", selection: $destination) {
                ForEach(library.targets) { target in Text(target.label + " · " + target.id).tag(target.id) }
            }
        } footer: { Text("开关只调整当前会话的加载范围，全局停用的扩展需要先启用。") }
        Section("可用扩展") {
            if library.items.isEmpty { Text("请先在 Skills 或 MCP 中安装扩展。") }
            ForEach(library.items) { item in
                Toggle(item.id + (item.enabled == true ? "" : "（已停用）"), isOn: Binding(get: {
                    item.enabled == true && item.includes(destination)
                }, set: { allow in
                    var command = item
                    if item.scope == "all" { command.scope = "exclude"; command.targets = [] }
                    var ids = Set(command.targets ?? [])
                    if allow == (command.scope == "include") { ids.insert(destination) } else { ids.remove(destination) }
                    command.targets = ids.sorted()
                    command.action = "save"
                    run(command)
                })).disabled(item.enabled != true || destination.isEmpty)
            }
        }
    }

    private func reset() { updating = nil; importing = false; source = ""; name = "" }
    private func run(_ command: GatewayExtension? = nil) { Task { await load(command) } }
    private func load(_ command: GatewayExtension?) async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let next = try await appState.apiClient.extensions(command)
            library = next
            if !next.targets.contains(where: { $0.id == destination }) { destination = next.targets.first?.id ?? "" }
            problem = false
            status = command == nil ? "全局安装，按会话加载。使用批准由 Agent 结合对话判断。" : "已保存，下一轮对话自动生效。"
            if command != nil { reset() }
        } catch { status = error.localizedDescription; problem = true }
    }
}

private struct ExtensionEditor: View {
    @State var item: GatewayExtension
    let destinations: [ExtensionLibrary.Destination]
    let save: (GatewayExtension) -> Void
    let update: () -> Void
    let remove: () -> Void

    var body: some View {
        DisclosureGroup {
            Text(item.detail ?? "").font(.caption).foregroundStyle(.secondary)
            Toggle("全局启用", isOn: Binding(get: { item.enabled == true }, set: { item.enabled = $0 }))
            Picker("使用权限", selection: Binding(get: { item.approval ?? "owner" }, set: { item.approval = $0 })) {
                Text("仅 OWNER 批准").tag("owner")
                Text("所有人可用").tag("everyone")
            }
            Picker("会话范围", selection: Binding(get: { item.scope ?? "include" }, set: { item.scope = $0; item.targets = [] })) {
                Text("全部会话").tag("all")
                Text("仅指定会话").tag("include")
                Text("屏蔽指定会话").tag("exclude")
            }
            if item.scope != "all" {
                ForEach(destinations) { target in
                    Toggle(target.label + " · " + target.id, isOn: Binding(get: {
                        item.targets?.contains(target.id) == true
                    }, set: { checked in
                        var ids = Set(item.targets ?? [])
                        if checked { ids.insert(target.id) } else { ids.remove(target.id) }
                        item.targets = ids.sorted()
                    })).toggleStyle(.checkbox)
                }
            }
            HStack {
                Button("保存") { var draft = item; draft.action = "save"; save(draft) }.buttonStyle(.borderedProminent)
                Button("更新…", action: update)
                Button("重新加载") { var draft = item; draft.action = "reload"; save(draft) }
                Spacer()
                Button("删除扩展", role: .destructive, action: remove)
            }
        } label: {
            HStack {
                Image(systemName: item.kind == "skill" ? "book.closed" : "server.rack")
                Text(item.name).fontWeight(.medium)
                Spacer()
                Text(item.enabled != true ? "已停用" : item.approval == "everyone" ? "所有人可用" : "仅 OWNER 批准")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}
