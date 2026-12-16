//! Ferramentas que permitem à IA mexer no código do próprio Zahrel.
//!
//! Segurança: toda operação é presa à pasta do projeto (resolução canônica
//! com `starts_with`), caminhos sensíveis são negados e escrita/comando
//! exigem aprovação do usuário no frontend (ver `commands.rs`).

use crate::ollama::ToolCall;
use serde_json::Value;
use std::collections::HashSet;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MAX_READ_BYTES: u64 = 64 * 1024;
const MAX_WRITE_CHARS: usize = 256_000;
const MAX_SEARCH_RESULTS: usize = 100;
const MAX_OUTPUT_CHARS: usize = 8_000;
const COMMAND_TIMEOUT: Duration = Duration::from_secs(180);

/// Pasta do projeto onde as ferramentas podem atuar.
pub fn resolve_project_root() -> PathBuf {
    if let Ok(root) = std::env::var("ZAHREL_PROJECT_ROOT") {
        if !root.trim().is_empty() {
            return PathBuf::from(root);
        }
    }
    // No build desta máquina, o caminho em tempo de compilação é a pasta real
    // do projeto (o .exe de release fica em zahrel-build\, fora da arvore).
    let compiled = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    compiled.canonicalize().unwrap_or(compiled)
}

fn root_canonical(root: &Path) -> PathBuf {
    root.canonicalize().unwrap_or_else(|_| root.to_path_buf())
}

fn nome_bloqueado(nome: &str) -> bool {
    nome == ".env"
        || nome.starts_with(".env.")
        || nome.ends_with(".pem")
        || nome.ends_with(".key")
        || matches!(nome, "id_rsa" | "id_ed25519" | "epaminondas-config.json")
}

fn contem_segmento(rel: &Path, proibidos: &[&str]) -> bool {
    rel.components().any(|c| match c {
        Component::Normal(s) => proibidos.contains(&s.to_string_lossy().as_ref()),
        _ => false,
    })
}

/// Resolve um caminho relativo existente, garantindo que ele fica na raiz.
fn resolve_existing(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(rel.trim());
    if rel_path.is_absolute() {
        return Err("use um caminho relativo a partir da pasta do projeto".to_string());
    }
    if let Some(name) = rel_path.file_name() {
        if nome_bloqueado(&name.to_string_lossy()) {
            return Err(format!("arquivo negado por segurança: {rel}"));
        }
    }
    if contem_segmento(rel_path, &[".git"]) {
        return Err("a pasta .git é somente leitura do sistema — acesso negado".to_string());
    }

    let candidate = if rel.trim().is_empty() || rel.trim() == "." {
        root.to_path_buf()
    } else {
        root.join(rel_path)
    };
    let canonical = candidate
        .canonicalize()
        .map_err(|e| format!("caminho não encontrado: {rel} ({e})"))?;
    if !canonical.starts_with(root_canonical(root)) {
        return Err(format!("caminho fora da pasta do projeto: {rel}"));
    }
    Ok(canonical)
}

/// Resolve o alvo de uma escrita, garantindo pai existente dentro da raiz.
fn resolve_write_target(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(rel.trim());
    if rel_path.is_absolute() || rel.trim().is_empty() {
        return Err("informe um caminho relativo de arquivo".to_string());
    }
    if contem_segmento(rel_path, &[".git", "node_modules", "target", "dist"]) {
        return Err("escrita nessa pasta é bloqueada (.git, node_modules, target, dist)".to_string());
    }
    let Some(file_name) = rel_path.file_name().map(|n| n.to_os_string()) else {
        return Err(format!("caminho inválido: {rel}"));
    };
    if nome_bloqueado(&file_name.to_string_lossy()) {
        return Err(format!("arquivo negado por segurança: {rel}"));
    }

    let parent_rel = rel_path.parent().unwrap_or_else(|| Path::new(""));
    let parent = if parent_rel.as_os_str().is_empty() {
        root_canonical(root)
    } else {
        resolve_existing(root, &parent_rel.to_string_lossy())?
    };
    if !parent.is_dir() {
        return Err(format!("a pasta pai não existe: {}", parent_rel.display()));
    }
    Ok(parent.join(file_name))
}

fn arg_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("argumento obrigatório ausente: {key}"))
}

fn listar(root: &Path, args: &Value) -> Result<String, String> {
    let rel = args.get("caminho").and_then(|v| v.as_str()).unwrap_or(".");
    let dir = resolve_existing(root, rel)?;
    if !dir.is_dir() {
        return Err(format!("não é uma pasta: {rel}"));
    }
    let mut names: Vec<String> = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            names.push(format!("{name}/"));
        } else {
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            names.push(format!("{name} ({size} bytes)"));
        }
    }
    names.sort();
    let total = names.len();
    names.truncate(200);
    let mut out = names.join("\n");
    if total > 200 {
        out.push_str(&format!("\n... (+{} entradas)", total - 200));
    }
    Ok(out)
}

fn ler(root: &Path, args: &Value) -> Result<String, String> {
    let rel = arg_str(args, "caminho")?;
    let path = resolve_existing(root, rel)?;
    if !path.is_file() {
        return Err(format!("não é um arquivo: {rel}"));
    }
    let file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(MAX_READ_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes[..bytes.len().min(8192)].contains(&0) {
        return Err("arquivo binário — leitura de texto negada".to_string());
    }
    let truncated = bytes.len() as u64 > MAX_READ_BYTES;
    bytes.truncate(MAX_READ_BYTES as usize);
    let mut text = String::from_utf8_lossy(&bytes).to_string();
    if truncated {
        text.push_str("\n... (truncado em 64 KB)");
    }
    Ok(text)
}

fn buscar(root: &Path, args: &Value) -> Result<String, String> {
    let padrao = arg_str(args, "padrao")?;
    let rel = args.get("caminho").and_then(|v| v.as_str()).unwrap_or(".");
    let base = resolve_existing(root, rel)?;
    let root_canon = root_canonical(root);
    let skip_dirs: HashSet<&str> = [".git", "node_modules", "target", "dist"].into_iter().collect();
    let exts: HashSet<&str> = [
        "rs", "ts", "tsx", "js", "jsx", "md", "json", "toml", "css", "html", "ps1", "cmd", "txt",
    ]
    .into_iter()
    .collect();

    let mut results: Vec<String> = Vec::new();
    let mut stack = vec![base];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if path.is_dir() {
                if !skip_dirs.contains(name.as_str()) {
                    stack.push(path);
                }
                continue;
            }
            let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase());
            if let Some(ext) = &ext {
                if !exts.contains(ext.as_str()) {
                    continue;
                }
            }
            if entry.metadata().map(|m| m.len()).unwrap_or(0) > 256 * 1024 {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            let shown = path.strip_prefix(&root_canon).unwrap_or(&path).display().to_string();
            for (i, line) in text.lines().enumerate() {
                if line.contains(padrao) {
                    let snippet: String = line.trim().chars().take(160).collect();
                    results.push(format!("{shown}:{}: {snippet}", i + 1));
                    if results.len() >= MAX_SEARCH_RESULTS {
                        break;
                    }
                }
            }
            if results.len() >= MAX_SEARCH_RESULTS {
                break;
            }
        }
        if results.len() >= MAX_SEARCH_RESULTS {
            break;
        }
    }
    results.sort();
    if results.is_empty() {
        Ok("nenhum resultado".to_string())
    } else {
        Ok(results.join("\n"))
    }
}

fn editar(root: &Path, args: &Value) -> Result<String, String> {
    let rel = arg_str(args, "caminho")?;
    let antigo = arg_str(args, "antigo")?;
    let novo = args.get("novo").and_then(|v| v.as_str()).unwrap_or("");
    let path = resolve_existing(root, rel)?;
    if !path.is_file() {
        return Err(format!("não é um arquivo: {rel}"));
    }
    let content = std::fs::read_to_string(&path).map_err(|e| format!("arquivo não é texto UTF-8 válido: {e}"))?;
    let occurrences = content.matches(antigo).count();
    if occurrences != 1 {
        return Err(format!(
            "o trecho a substituir aparece {occurrences} vez(es) em {rel}; precisa aparecer exatamente 1"
        ));
    }
    let updated = content.replacen(antigo, novo, 1);
    std::fs::write(&path, updated).map_err(|e| e.to_string())?;
    Ok(format!("OK: {rel} editado ({} -> {} caracteres no trecho)", antigo.chars().count(), novo.chars().count()))
}

fn escrever(root: &Path, args: &Value) -> Result<String, String> {
    let rel = arg_str(args, "caminho")?;
    let conteudo = args.get("conteudo").and_then(|v| v.as_str()).unwrap_or("");
    if conteudo.chars().count() > MAX_WRITE_CHARS {
        return Err("conteúdo grande demais (limite de 256 mil caracteres)".to_string());
    }
    let target = resolve_write_target(root, rel)?;
    if target.is_dir() {
        return Err(format!("o caminho já é uma pasta: {rel}"));
    }
    std::fs::write(&target, conteudo).map_err(|e| e.to_string())?;
    Ok(format!("OK: {rel} escrito ({} caracteres)", conteudo.chars().count()))
}

fn tail(text: String, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text;
    }
    let skipped = text.chars().count() - max_chars;
    let tail: String = text.chars().skip(skipped).collect();
    format!("... (cortado, {skipped} caracteres anteriores)\n{tail}")
}

fn rodar(root: &Path, args: &Value) -> Result<String, String> {
    let comando = arg_str(args, "comando")?;
    let argumentos: Vec<String> = args
        .get("argumentos")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();

    let program_name = Path::new(comando)
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_else(|| comando.to_lowercase());
    const SHELLS: &[&str] = &[
        "cmd", "cmd.exe", "powershell", "powershell.exe", "pwsh", "pwsh.exe", "sh", "bash", "del",
        "erase", "shutdown", "format", "rd", "rmdir", "rm",
    ];
    if SHELLS.contains(&program_name.as_str()) {
        return Err(format!(
            "programa negado por segurança: {comando} (rode o programa direto, sem shell)"
        ));
    }

    let mut child = Command::new(comando)
        .args(&argumentos)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("não consegui iniciar {comando}: {e}"))?;

    let mut out_pipe = child.stdout.take().expect("stdout piped");
    let mut err_pipe = child.stderr.take().expect("stderr piped");
    let out_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = out_pipe.read_to_end(&mut buf);
        buf
    });
    let err_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = err_pipe.read_to_end(&mut buf);
        buf
    });

    let started = Instant::now();
    let mut timed_out = false;
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None => {
                if started.elapsed() > COMMAND_TIMEOUT {
                    timed_out = true;
                    let _ = child.kill();
                    break child.wait().map_err(|e| e.to_string())?;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    };

    let stdout = String::from_utf8_lossy(&out_thread.join().unwrap_or_default()).to_string();
    let stderr = String::from_utf8_lossy(&err_thread.join().unwrap_or_default()).to_string();
    Ok(format!(
        "comando: {comando} {}\nexit code: {}{}\n--- stdout ---\n{}\n--- stderr ---\n{}",
        argumentos.join(" "),
        status.code().map(|c| c.to_string()).unwrap_or_else(|| "sinal".to_string()),
        if timed_out { " (TIMEOUT de 180s, processo encerrado)" } else { "" },
        tail(stdout, MAX_OUTPUT_CHARS),
        tail(stderr, MAX_OUTPUT_CHARS),
    ))
}

/// Executa uma chamada de ferramenta já aprovada (ou que dispensa aprovação).
pub fn execute(root: &Path, name: &str, args: &Value) -> Result<String, String> {
    match name {
        "listar_arquivos" => listar(root, args),
        "ler_arquivo" => ler(root, args),
        "buscar_texto" => buscar(root, args),
        "editar_arquivo" => editar(root, args),
        "escrever_arquivo" => escrever(root, args),
        "rodar_comando" => rodar(root, args),
        other => Err(format!("ferramenta desconhecida: {other}")),
    }
}

pub fn requires_approval(name: &str) -> bool {
    matches!(name, "editar_arquivo" | "escrever_arquivo" | "rodar_comando")
}

fn preview(texto: &str, max: usize) -> String {
    let mut out: String = texto.chars().take(max).collect();
    if texto.chars().count() > max {
        out.push('…');
    }
    out
}

/// Resumo legível para o modal de aprovação (sem despejar o arquivo inteiro).
pub fn summarize(call: &ToolCall) -> String {
    let args = &call.arguments;
    let get = |k: &str| args.get(k).and_then(|v| v.as_str()).unwrap_or("");
    match call.name.as_str() {
        "editar_arquivo" => format!(
            "editar_arquivo {}\ntrocar:\n{}\npor:\n{}",
            get("caminho"),
            preview(get("antigo"), 300),
            preview(get("novo"), 300),
        ),
        "escrever_arquivo" => format!(
            "escrever_arquivo {} ({} caracteres)\ncomeço:\n{}",
            get("caminho"),
            get("conteudo").chars().count(),
            preview(get("conteudo"), 300),
        ),
        "rodar_comando" => {
            let argumentos: Vec<String> = args
                .get("argumentos")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            format!("rodar_comando (na pasta do projeto):\n{} {}", get("comando"), argumentos.join(" "))
        }
        other => format!("{other} {}", preview(&args.to_string(), 300)),
    }
}

/// Definições das ferramentas no formato aceito por Ollama e OpenAI-compat.
pub fn definitions() -> Value {
    serde_json::json!([
        {
            "type": "function",
            "function": {
                "name": "listar_arquivos",
                "description": "Lista os arquivos de uma pasta do projeto Zahrel (relativo à raiz). Use para explorar antes de ler ou editar.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "caminho": {"type": "string", "description": "Pasta relativa à raiz do projeto. Omitir para a raiz."}
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "ler_arquivo",
                "description": "Lê um arquivo de texto do projeto (até 64 KB). Caminhos relativos à raiz.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "caminho": {"type": "string", "description": "Arquivo relativo à raiz do projeto"}
                    },
                    "required": ["caminho"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "buscar_texto",
                "description": "Busca um texto literal nos arquivos de código e documentação do projeto. Devolve arquivo:linha: trecho.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "padrao": {"type": "string", "description": "Texto literal a procurar"},
                        "caminho": {"type": "string", "description": "Pasta relativa onde buscar. Omitir para o projeto inteiro"}
                    },
                    "required": ["padrao"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "editar_arquivo",
                "description": "Substitui exatamente uma ocorrência de um trecho por outro num arquivo do projeto. Requer aprovação do usuário. Prefira este método a reescrever o arquivo inteiro.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "caminho": {"type": "string", "description": "Arquivo relativo à raiz do projeto"},
                        "antigo": {"type": "string", "description": "Trecho exato atual (completo, do arquivo)"},
                        "novo": {"type": "string", "description": "Texto que substitui o trecho"}
                    },
                    "required": ["caminho", "antigo", "novo"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "escrever_arquivo",
                "description": "Cria ou sobrescreve um arquivo de texto do projeto. Requer aprovação do usuário. A pasta pai precisa existir.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "caminho": {"type": "string", "description": "Arquivo relativo à raiz do projeto"},
                        "conteudo": {"type": "string", "description": "Conteúdo completo do arquivo"}
                    },
                    "required": ["caminho", "conteudo"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "rodar_comando",
                "description": "Roda um programa na pasta do projeto (sem shell): testes, typecheck, build. Requer aprovação do usuário. Timeout de 180s.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "comando": {"type": "string", "description": "Programa, ex.: cargo, git, node"},
                        "argumentos": {"type": "array", "items": {"type": "string"}, "description": "Argumentos do programa"}
                    },
                    "required": ["comando"]
                }
            }
        }
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_root(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("zahrel-tools-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("src")).expect("criar raiz");
        std::fs::write(root.join("src/a.txt"), "hello world hello").expect("escrever");
        root
    }

    #[test]
    fn le_e_lista_dentro_da_raiz() {
        let root = temp_root("le");
        assert_eq!(execute(&root, "ler_arquivo", &json!({"caminho": "src/a.txt"})).unwrap(), "hello world hello");
        let list = execute(&root, "listar_arquivos", &json!({"caminho": "src"})).unwrap();
        assert!(list.contains("a.txt"), "lista deve conter a.txt: {list}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn bloqueia_fora_da_raiz_e_sensiveis() {
        let root = temp_root("bloqueio");
        assert!(execute(&root, "ler_arquivo", &json!({"caminho": "../fora.txt"})).is_err());
        assert!(execute(&root, "ler_arquivo", &json!({"caminho": ".env"})).is_err());
        assert!(execute(&root, "escrever_arquivo", &json!({"caminho": ".env", "conteudo": "x"})).is_err());
        assert!(execute(&root, "escrever_arquivo", &json!({"caminho": "../fora.txt", "conteudo": "x"})).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn editar_exige_ocorrencia_unica() {
        let root = temp_root("editar");
        let dup = execute(&root, "editar_arquivo", &json!({"caminho": "src/a.txt", "antigo": "hello", "novo": "oi"}));
        assert!(dup.is_err(), "trecho repetido deve falhar: {dup:?}");
        let ok = execute(&root, "editar_arquivo", &json!({"caminho": "src/a.txt", "antigo": "world hello", "novo": "mundo"}))
            .expect("edição única deve passar");
        assert!(ok.starts_with("OK"));
        assert_eq!(std::fs::read_to_string(root.join("src/a.txt")).unwrap(), "hello mundo");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn buscar_encontra_e_shell_e_negado() {
        let root = temp_root("buscar");
        let found = execute(&root, "buscar_texto", &json!({"padrao": "world"})).unwrap();
        assert!(found.contains("a.txt:1"), "busca deve achar: {found}");
        let denied = execute(&root, "rodar_comando", &json!({"comando": "cmd", "argumentos": ["/c", "dir"]}));
        assert!(denied.is_err(), "shell deve ser negado: {denied:?}");
        assert!(requires_approval("rodar_comando"));
        assert!(!requires_approval("ler_arquivo"));
        let _ = std::fs::remove_dir_all(&root);
    }
}
