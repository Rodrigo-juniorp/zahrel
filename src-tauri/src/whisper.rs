//! STT local com whisper.cpp: o áudio nunca sai da máquina.
//!
//! Nem o binário nem o modelo vão no instalador (~2 MB). O usuário baixa sob
//! demanda, uma vez, para `<dados do app>/whisper/`:
//!
//! - motor: `whisper-bin-x64.zip` da release b5907 do ggml-org/whisper.cpp
//!   (~9 MB, ZIP com `Release/whisper-cli.exe` + DLLs do ggml);
//! - modelos: `ggml-base.bin` (141 MB, ~3 s numa frase) ou `ggml-small.bin`
//!   (465 MB, mais preciso, ~13 s numa frase numa máquina com i7-4770).
//!
//! A transcrição roda `whisper-cli.exe -m <modelo> -f <wav> -l <idioma> -nt -np`
//! sobre um WAV 16 kHz mono gravado pela interface (ver `src/lib/speech.ts`).

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

const ENGINE_ZIP_URL: &str =
    "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip";
const MODEL_BASE_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

/// Modelos conhecidos: chave -> (arquivo, tamanho esperado em bytes).
pub const MODELS: &[(&str, &str, u64)] = &[
    ("base", "ggml-base.bin", 147_951_465),
    ("small", "ggml-small.bin", 487_601_967),
];

static TEMP_COUNTER: AtomicUsize = AtomicUsize::new(0);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperStatus {
    /// `whisper-cli.exe` presente na pasta do motor.
    pub instalado: bool,
    /// Chaves dos modelos já baixados ("base", "small").
    pub modelos: Vec<String>,
}

pub fn cli_path(root: &Path) -> PathBuf {
    root.join("Release").join("whisper-cli.exe")
}

fn model_entry(modelo: &str) -> Result<(&'static str, u64), String> {
    MODELS
        .iter()
        .find(|(chave, _, _)| *chave == modelo)
        .map(|(_, arquivo, tamanho)| (*arquivo, *tamanho))
        .ok_or_else(|| format!("modelo Whisper desconhecido: {modelo} (use \"base\" ou \"small\")"))
}

/// Baixado por inteiro quando o tamanho confere (cópia interrompida não vale).
fn model_pronto(path: &Path, esperado: u64) -> bool {
    std::fs::metadata(path).map(|m| m.len() == esperado).unwrap_or(false)
}

pub fn status(root: &Path) -> WhisperStatus {
    let instalado = cli_path(root).is_file();
    let modelos = MODELS
        .iter()
        .filter(|(_, arquivo, tamanho)| model_pronto(&root.join("models").join(arquivo), *tamanho))
        .map(|(chave, _, _)| chave.to_string())
        .collect();
    WhisperStatus { instalado, modelos }
}

/// Baixa um arquivo com progresso (0..=100) informado a cada pedaço.
async fn download_to(
    client: &reqwest::Client,
    url: &str,
    destino: &Path,
    on_progress: &(dyn Fn(f64) + Send + Sync),
) -> Result<(), String> {
    use futures_util::StreamExt;
    use std::io::Write;

    if let Some(pai) = destino.parent() {
        std::fs::create_dir_all(pai).map_err(|e| format!("não foi possível criar a pasta: {e}"))?;
    }
    let parcial = destino.with_extension("part");
    let _ = std::fs::remove_file(&parcial);

    let response = client
        .get(url)
        .timeout(Duration::from_secs(1800))
        .send()
        .await
        .map_err(|e| format!("download falhou ({url}): {e}"))?;
    if !response.status().is_success() {
        return Err(format!("o servidor respondeu {} ao baixar {url}", response.status()));
    }
    let total = response.content_length().unwrap_or(0);

    let mut arquivo = std::fs::File::create(&parcial)
        .map_err(|e| format!("não foi possível criar o arquivo temporário: {e}"))?;
    let mut baixado: u64 = 0;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("download interrompido: {e}"))?;
        arquivo
            .write_all(&chunk)
            .map_err(|e| format!("não foi possível gravar o download: {e}"))?;
        baixado += chunk.len() as u64;
        if total > 0 {
            on_progress((baixado as f64 / total as f64) * 100.0);
        }
    }
    drop(arquivo);
    std::fs::rename(&parcial, destino)
        .map_err(|e| format!("não foi possível concluir o download: {e}"))?;
    on_progress(100.0);
    Ok(())
}

/// Baixa e extrai o motor (só entradas `Release/`, sem sair da pasta destino).
pub fn download_engine_sync(
    root: &Path,
    zip_bytes: &[u8],
) -> Result<(), String> {
    let cursor = std::io::Cursor::new(zip_bytes);
    let mut zip = zip::ZipArchive::new(cursor).map_err(|e| format!("ZIP do motor inválido: {e}"))?;
    std::fs::create_dir_all(root.join("Release"))
        .map_err(|e| format!("não foi possível criar a pasta do motor: {e}"))?;

    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| format!("entrada do ZIP ilegível: {e}"))?;
        let caminho = entry.name().to_string();
        let Some(rel) = caminho.strip_prefix("Release/") else {
            continue;
        };
        if rel.is_empty() || rel.ends_with('/') {
            continue;
        }
        // Nada de ".." ou caminho absoluto escapando da pasta do motor.
        if Path::new(rel).components().any(|c| matches!(c, std::path::Component::ParentDir)) {
            continue;
        }
        let destino = root.join("Release").join(rel);
        if let Some(pai) = destino.parent() {
            std::fs::create_dir_all(pai).map_err(|e| format!("não foi possível criar pasta: {e}"))?;
        }
        let mut saida = std::fs::File::create(&destino)
            .map_err(|e| format!("não foi possível gravar {}: {e}", entry.name()))?;
        std::io::copy(&mut entry, &mut saida)
            .map_err(|e| format!("não foi possível extrair {}: {e}", entry.name()))?;
    }

    if cli_path(root).is_file() {
        Ok(())
    } else {
        Err("o pacote baixado não contém whisper-cli.exe".to_string())
    }
}

/// Baixa o motor completo (download + extração). Chamado via spawn_blocking
/// pelo comando IPC; o download em si usa o cliente HTTP compartilhado.
pub async fn download_engine<F>(client: &reqwest::Client, root: &Path, on_progress: F) -> Result<(), String>
where
    F: Fn(f64) + Send + Sync,
{
    if cli_path(root).is_file() {
        on_progress(100.0);
        return Ok(());
    }
    let destino = root.join("whisper-bin-x64.zip");
    download_to(client, ENGINE_ZIP_URL, &destino, &on_progress).await?;
    let bytes = std::fs::read(&destino).map_err(|e| format!("não foi possível ler o ZIP do motor: {e}"))?;
    let root_owned = root.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || download_engine_sync(&root_owned, &bytes))
        .await
        .map_err(|e| format!("falha ao extrair o motor: {e}"))??;
    let _ = std::fs::remove_file(&destino);
    Ok(())
}

/// Baixa um modelo Whisper ("base" ou "small").
pub async fn download_model<F>(
    client: &reqwest::Client,
    root: &Path,
    modelo: &str,
    on_progress: F,
) -> Result<(), String>
where
    F: Fn(f64) + Send + Sync,
{
    let (arquivo, esperado) = model_entry(modelo)?;
    let destino = root.join("models").join(arquivo);
    if model_pronto(&destino, esperado) {
        on_progress(100.0);
        return Ok(());
    }
    let url = format!("{MODEL_BASE_URL}/{arquivo}");
    download_to(client, &url, &destino, &on_progress).await?;
    if !model_pronto(&destino, esperado) {
        let _ = std::fs::remove_file(&destino);
        return Err(format!(
            "o download de {arquivo} terminou com tamanho inesperado — tente de novo"
        ));
    }
    Ok(())
}

/// Transcreve um WAV (base64) já gravado pela interface. Bloqueante: rode via
/// spawn_blocking. Devolve o texto reconhecido, sem pontuação de tempo.
pub fn transcribe_sync(root: &Path, modelo: &str, idioma: &str, wav_base64: &str) -> Result<String, String> {
    let cli = cli_path(root);
    if !cli.is_file() {
        return Err("o motor Whisper ainda não foi baixado (Ajustes → Voz → baixar motor)".to_string());
    }
    let (arquivo, esperado) = model_entry(modelo)?;
    let modelo_path = root.join("models").join(arquivo);
    if !model_pronto(&modelo_path, esperado) {
        return Err(format!(
            "o modelo Whisper \"{modelo}\" ainda não foi baixado (Ajustes → Voz)"
        ));
    }

    let wav = BASE64
        .decode(wav_base64.trim())
        .map_err(|e| format!("áudio inválido recebido da interface: {e}"))?;
    // WAV vazio ou só cabeçalho: nada para reconhecer (silêncio/microfone mudo).
    if wav.len() < 1_000 {
        return Ok(String::new());
    }

    std::fs::create_dir_all(root.join("tmp")).map_err(|e| format!("não foi possível criar a pasta temporária: {e}"))?;
    let n = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let wav_path = root.join("tmp").join(format!("gravacao-{}-{n}.wav", std::process::id()));
    std::fs::write(&wav_path, &wav).map_err(|e| format!("não foi possível gravar o áudio: {e}"))?;

    let lang = if idioma.trim().is_empty() { "pt" } else { idioma }.split('-').next().unwrap_or("pt");
    let output = std::process::Command::new(&cli)
        .arg("-m")
        .arg(&modelo_path)
        .arg("-f")
        .arg(&wav_path)
        .arg("-l")
        .arg(lang)
        .arg("-nt")
        .arg("-np")
        .arg("-t")
        .arg("4")
        .output();

    let _ = std::fs::remove_file(&wav_path);
    let output = output.map_err(|e| format!("não foi possível executar o Whisper: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detalhe: String = stderr.chars().take(300).collect();
        return Err(format!("o Whisper falhou ({}): {detalhe}", output.status));
    }
    let texto = String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    Ok(texto.trim().to_string())
}

/// Lê um ZIP da memória até o fim (helper usado nos testes).
#[cfg(test)]
fn arquivos_em_zip(bytes: &[u8]) -> Result<Vec<String>, String> {
    use std::io::Read as _;
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|e| format!("zip inválido: {e}"))?;
    let mut nomes = Vec::new();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
        let mut buf = Vec::new();
        entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
        nomes.push(format!("{}:{}", entry.name(), buf.len()));
    }
    Ok(nomes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root() -> PathBuf {
        static CONTADOR: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = CONTADOR.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "zahrel-whisper-{}-{n}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).expect("pasta temporária");
        dir
    }

    #[test]
    fn extrai_apenas_release_e_recusa_zip_sem_cli() {
        use std::io::Write;
        let root = temp_root();

        // ZIP mínimo montado à mão com a crate `zip` (modo escrita).
        let mut buf = Vec::new();
        {
            let mut writer = zip::ZipWriter::new(std::io::Cursor::new(&mut buf));
            let opts: zip::write::SimpleFileOptions = Default::default();
            writer.start_file("Release/whisper-cli.exe", opts).expect("entrada cli");
            writer.write_all(b"MZ...").expect("conteúdo cli");
            writer.start_file("Release/ggml.dll", opts).expect("entrada dll");
            writer.write_all(b"dll").expect("conteúdo dll");
            writer.start_file("fora.txt", opts).expect("entrada fora");
            writer.write_all(b"nao extrair").expect("conteudo fora");
            writer.finish().expect("fechar zip");
        }
        assert_eq!(arquivos_em_zip(&buf).expect("ler zip").len(), 3);

        download_engine_sync(&root, &buf).expect("extrair motor");
        assert!(cli_path(&root).is_file());
        assert!(root.join("Release").join("ggml.dll").is_file());
        assert!(!root.join("fora.txt").exists());

        // ZIP sem o cli: erro claro.
        let mut buf2 = Vec::new();
        {
            let mut writer = zip::ZipWriter::new(std::io::Cursor::new(&mut buf2));
            let opts: zip::write::SimpleFileOptions = Default::default();
            writer.start_file("Release/outro.exe", opts).expect("entrada");
            writer.write_all(b"x").expect("conteúdo");
            writer.finish().expect("fechar zip");
        }
        let root2 = temp_root();
        assert!(download_engine_sync(&root2, &buf2).is_err());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(root2);
    }

    #[test]
    fn status_reflete_motor_e_modelos_presentes() {
        let root = temp_root();
        let st = status(&root);
        assert!(!st.instalado);
        assert!(st.modelos.is_empty());

        std::fs::create_dir_all(root.join("Release")).expect("pasta Release");
        std::fs::write(cli_path(&root), b"MZ").expect("cli falso");
        std::fs::create_dir_all(root.join("models")).expect("pasta models");
        // Arquivo com tamanho errado não conta como modelo baixado.
        std::fs::write(root.join("models").join("ggml-base.bin"), b"curto").expect("modelo falso");
        let st = status(&root);
        assert!(st.instalado);
        assert!(st.modelos.is_empty());
        let _ = std::fs::remove_dir_all(root);
    }
}
