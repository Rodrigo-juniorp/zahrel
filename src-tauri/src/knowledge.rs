//! Base de conhecimento local do usuário ("notas").
//!
//! Cada nota é um arquivo `.md`, `.markdown` ou `.txt` numa pasta do usuário
//! (`<dados do app>/conhecimento`). Quando uma conversa começa, o ZAHREL busca
//! os trechos mais relevantes para a última mensagem do usuário e injeta só
//! esses trechos no system prompt — vale para qualquer modelo (Ollama local ou
//! Nemotron na nuvem).
//!
//! A busca é lexical (BM25) e sem dependências: normaliza acentos e caixa,
//! remove palavras vazias em português/inglês, quebra as notas em blocos de
//! até ~1.100 caracteres e pontua cada bloco pela frequência dos termos. Não é
//! semântica/embeddings: pergunta e nota precisam compartilhar palavras
//! relevantes. Em troca, não há índice para manter, nem banco, nem download.

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

/// Teto por nota ao adicionar/importar pela interface.
pub const MAX_NOTE_CHARS: usize = 200_000;
/// Teto total lido do disco numa busca (protege contra pastas gigantes).
const MAX_TOTAL_BYTES: usize = 2 * 1024 * 1024;
/// Teto de notas lidas numa busca.
const MAX_NOTES: usize = 200;
/// Tamanho-alvo dos blocos de uma nota.
const CHUNK_CHARS: usize = 1_100;
/// Máximo de termos da pergunta usados na busca.
const MAX_QUERY_TOKENS: usize = 32;
/// Máximo de blocos devolvidos por pergunta.
const MAX_CHUNKS: usize = 4;
/// Pontuação mínima para um bloco entrar no contexto.
const MIN_SCORE: f64 = 0.5;

// Constantes do BM25.
const K1: f64 = 1.2;
const B: f64 = 0.75;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeNote {
    /// Nome do arquivo dentro da pasta de conhecimento (identificador).
    pub arquivo: String,
    pub titulo: String,
    pub caracteres: usize,
    pub previa: String,
}

fn extensao_ok(ext: &str) -> bool {
    matches!(ext.to_ascii_lowercase().as_str(), "md" | "markdown" | "txt")
}

/// Remove acentos comuns do português (e marcas combinantes em NFD).
fn sem_acento(c: char) -> char {
    match c {
        'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        'ñ' => 'n',
        'ý' | 'ÿ' => 'y',
        _ => c,
    }
}

const STOPWORDS: &[&str] = &[
    // português
    "a", "as", "ao", "aos", "aquilo", "aquele", "aquela", "aqueles", "aquelas", "com", "como", "da",
    "das", "de", "dela", "delas", "dele", "deles", "depois", "do", "dos", "e", "ela", "elas", "ele",
    "eles", "em", "entre", "era", "eram", "essa", "essas", "esse", "esses", "esta", "estas", "este",
    "estes", "eu", "foi", "for", "foram", "fosse", "ha", "isso", "isto", "ja", "lhe", "lhes", "mais",
    "mas", "me", "mesmo", "meu", "meus", "minha", "minhas", "muito", "na", "nao", "nas", "nem", "no",
    "nos", "nós", "nossa", "nossas", "nosso", "nossos", "num", "numa", "o", "os", "ou", "para", "pela",
    "pelas", "pelo", "pelos", "pode", "por", "porque", "qual", "quais", "quando", "que", "quem",
    "se", "sem", "ser", "seu", "seus", "so", "sua", "suas", "tambem", "te", "tem", "ter", "teu",
    "teus", "teve", "tinha", "toda", "todas", "todo", "todos", "tu", "tua", "tuas", "um", "uma", "umas",
    "uns", "voce", "voces", "vos", "a", "as", "e", "sao", "sobre", "sou", "esta", "estao", "estou",
    // inglês
    "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "do", "does", "for", "from", "had",
    "has", "have", "he", "her", "his", "how", "i", "if", "in", "into", "is", "it", "its", "like", "me",
    "my", "no", "not", "of", "on", "or", "our", "she", "so", "that", "the", "their", "them", "then",
    "there", "these", "they", "this", "to", "was", "we", "were", "what", "when", "where", "which",
    "who", "will", "with", "you", "your",
];

fn push_token(out: &mut Vec<String>, token: String) {
    let len = token.chars().count();
    if len >= 2 && !STOPWORDS.contains(&token.as_str()) {
        out.push(token);
    }
}

/// Minúsculas, sem acento, só letras/números; descarta palavras vazias.
pub fn tokenize(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut atual = String::new();
    for raw in text.to_lowercase().chars() {
        if ('\u{0300}'..='\u{036f}').contains(&raw) {
            continue;
        }
        let c = sem_acento(raw);
        if c.is_alphanumeric() {
            if atual.chars().count() < 48 {
                atual.push(c);
            }
        } else if !atual.is_empty() {
            push_token(&mut out, std::mem::take(&mut atual));
        }
    }
    if !atual.is_empty() {
        push_token(&mut out, atual);
    }
    out
}

/// Nome de arquivo seguro derivado do texto (só `a-z0-9-`).
fn slug(text: &str) -> String {
    let mut out = String::new();
    let mut ultimo_hifen = true;
    for raw in text.to_lowercase().chars() {
        let c = sem_acento(raw);
        if c.is_ascii_alphanumeric() {
            out.push(c);
            ultimo_hifen = false;
        } else if !ultimo_hifen && out.len() < 60 {
            out.push('-');
            ultimo_hifen = true;
        }
        if out.len() >= 61 {
            break;
        }
    }
    let limpo = out.trim_matches('-').to_string();
    if limpo.is_empty() {
        "nota".to_string()
    } else {
        limpo
    }
}

fn nome_livre(root: &Path, base: &str, ext: &str) -> String {
    for i in 1..=999 {
        let nome = if i == 1 { format!("{base}.{ext}") } else { format!("{base}-{i}.{ext}") };
        if !root.join(&nome).exists() {
            return nome;
        }
    }
    format!("{base}-{}.{ext}", std::process::id())
}

fn ler_texto(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn titulo_de(arquivo: &str, texto: &str) -> String {
    for linha in texto.lines().take(20) {
        if let Some(titulo) = linha.trim().strip_prefix("# ") {
            let titulo = titulo.trim();
            if !titulo.is_empty() {
                return titulo.chars().take(120).collect();
            }
        }
    }
    let stem = Path::new(arquivo)
        .file_stem()
        .map(|s| s.to_string_lossy().replace(['-', '_'], " "))
        .unwrap_or_default();
    let stem = stem.trim();
    if stem.is_empty() {
        "Nota sem título".to_string()
    } else {
        stem.to_string()
    }
}

fn previa_de(texto: &str) -> String {
    let limpo = texto
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .collect::<Vec<_>>()
        .join(" ");
    let resumo: String = limpo.chars().take(160).collect();
    if limpo.chars().count() > 160 {
        format!("{resumo}…")
    } else {
        resumo
    }
}

fn note_from(arquivo: &str, texto: &str) -> KnowledgeNote {
    KnowledgeNote {
        arquivo: arquivo.to_string(),
        titulo: titulo_de(arquivo, texto),
        caracteres: texto.chars().count(),
        previa: previa_de(texto),
    }
}

/// Lista as notas da pasta (ordem alfabética de título).
pub fn list_notes(root: &Path) -> Vec<KnowledgeNote> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut notes = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(arquivo) = path.file_name().and_then(|n| n.to_str()).map(str::to_string) else {
            continue;
        };
        if arquivo.starts_with('.') {
            continue;
        }
        let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        if !extensao_ok(ext) {
            continue;
        }
        let Some(texto) = ler_texto(&path) else {
            continue;
        };
        notes.push(note_from(&arquivo, &texto));
        if notes.len() >= MAX_NOTES {
            break;
        }
    }
    notes.sort_by_key(|n| n.titulo.to_lowercase());
    notes
}

/// Cria uma nota nova a partir de título + conteúdo.
pub fn add_note(root: &Path, titulo: &str, conteudo: &str) -> Result<KnowledgeNote, String> {
    let titulo = titulo.trim();
    let conteudo = conteudo.trim();
    if titulo.is_empty() {
        return Err("Dê um título para a nota.".to_string());
    }
    if titulo.chars().count() > 120 {
        return Err("O título pode ter no máximo 120 caracteres.".to_string());
    }
    if conteudo.is_empty() {
        return Err("Escreva o conteúdo da nota.".to_string());
    }
    let texto = format!("# {titulo}\n\n{conteudo}\n");
    if texto.chars().count() > MAX_NOTE_CHARS {
        return Err(format!(
            "Nota grande demais ({} caracteres). O limite é {} mil caracteres por nota — divida em mais de uma.",
            texto.chars().count(),
            MAX_NOTE_CHARS / 1000
        ));
    }

    std::fs::create_dir_all(root).map_err(|e| format!("não foi possível criar a pasta de conhecimento: {e}"))?;
    let arquivo = nome_livre(root, &slug(titulo), "md");
    std::fs::write(root.join(&arquivo), &texto).map_err(|e| format!("não foi possível salvar a nota: {e}"))?;
    Ok(note_from(&arquivo, &texto))
}

/// Importa um arquivo `.md`/`.markdown`/`.txt` cujo conteúdo o frontend já leu.
/// O nome é sanitizado (sem caminho, sem extensão estranha) e nunca sobrescreve
/// uma nota existente: ganha sufixo `-2`, `-3`…
pub fn import_note(root: &Path, nome_original: &str, conteudo: &str) -> Result<KnowledgeNote, String> {
    let original = Path::new(nome_original.trim());
    let file_name = original
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "nome de arquivo inválido".to_string())?;
    let ext = original
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .ok_or_else(|| "use arquivos .md, .markdown ou .txt".to_string())?;
    if !extensao_ok(&ext) {
        return Err(format!("extensão .{ext} não suportada (use .md, .markdown ou .txt)"));
    }
    let conteudo = conteudo.trim();
    if conteudo.is_empty() {
        return Err(format!("{file_name} está vazio"));
    }
    if conteudo.chars().count() > MAX_NOTE_CHARS {
        return Err(format!(
            "{file_name} é grande demais ({} caracteres; o limite é {} mil por nota) — divida em partes.",
            conteudo.chars().count(),
            MAX_NOTE_CHARS / 1000
        ));
    }
    let stem = original.file_stem().and_then(|s| s.to_str()).unwrap_or("nota");
    std::fs::create_dir_all(root).map_err(|e| format!("não foi possível criar a pasta de conhecimento: {e}"))?;
    let arquivo = nome_livre(root, &slug(stem), &ext);
    let texto = format!("{conteudo}\n");
    std::fs::write(root.join(&arquivo), &texto).map_err(|e| format!("não foi possível salvar {file_name}: {e}"))?;
    Ok(note_from(&arquivo, &texto))
}

/// Remove uma nota pelo nome do arquivo (nunca sai da pasta de conhecimento).
pub fn remove_note(root: &Path, arquivo: &str) -> Result<(), String> {
    let nome = arquivo.trim();
    let rel = Path::new(nome);
    if nome.is_empty()
        || rel.is_absolute()
        || rel.components().count() != 1
        || nome.contains(['/', '\\'])
        || nome.contains("..")
    {
        return Err("nome de nota inválido".to_string());
    }
    let ext = rel
        .extension()
        .and_then(|e| e.to_str())
        .ok_or_else(|| "nome de nota inválido".to_string())?;
    if !extensao_ok(ext) {
        return Err("nome de nota inválido".to_string());
    }
    let alvo = root.join(rel);
    if !alvo.is_file() {
        return Err(format!("nota não encontrada: {nome}"));
    }
    std::fs::remove_file(&alvo).map_err(|e| format!("não foi possível remover {nome}: {e}"))
}

/// Abre a pasta de conhecimento no Explorador (cria se ainda não existe).
pub fn open_folder(root: &Path) -> Result<String, String> {
    std::fs::create_dir_all(root).map_err(|e| format!("não foi possível criar a pasta de conhecimento: {e}"))?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(root)
            .spawn()
            .map_err(|e| format!("não foi possível abrir o Explorador: {e}"))?;
    }
    #[cfg(not(windows))]
    {
        return Err("abrir a pasta só é suportado no Windows".to_string());
    }
    Ok(root.display().to_string())
}

fn queuebrar(texto: &str, limite: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut atual = String::new();
    for palavra in texto.split_whitespace() {
        if !atual.is_empty() && atual.chars().count() + palavra.chars().count() + 1 > limite {
            out.push(std::mem::take(&mut atual));
        }
        if !atual.is_empty() {
            atual.push(' ');
        }
        atual.push_str(palavra);
        // Palavra absurda maior que o bloco: corta no limite.
        while atual.chars().count() > limite {
            let corte = atual.char_indices().nth(limite).map(|(i, _)| i).unwrap_or(atual.len());
            let resto = atual.split_off(corte);
            out.push(std::mem::take(&mut atual));
            atual = resto;
        }
    }
    if !atual.is_empty() {
        out.push(atual);
    }
    out
}

/// Divide a nota em blocos de até CHUNK_CHARS, respeitando parágrafos.
fn chunks_of(texto: &str) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut atual = String::new();
    for paragrafo in texto.split("\n\n") {
        let paragrafo = paragrafo.trim();
        if paragrafo.is_empty() {
            continue;
        }
        if paragrafo.chars().count() > CHUNK_CHARS {
            if !atual.is_empty() {
                chunks.push(std::mem::take(&mut atual));
            }
            chunks.extend(queuebrar(paragrafo, CHUNK_CHARS));
            continue;
        }
        if !atual.is_empty() && atual.chars().count() + paragrafo.chars().count() + 2 > CHUNK_CHARS {
            chunks.push(std::mem::take(&mut atual));
        }
        if !atual.is_empty() {
            atual.push_str("\n\n");
        }
        atual.push_str(paragrafo);
    }
    if !atual.is_empty() {
        chunks.push(atual);
    }
    chunks.into_iter().filter(|c| !c.trim().is_empty()).collect()
}

struct Chunk {
    titulo: String,
    texto: String,
    tokens: Vec<String>,
    title_tokens: HashSet<String>,
}

struct Index {
    chunks: Vec<Chunk>,
    df: HashMap<String, usize>,
    avg_len: f64,
}

fn build_index(root: &Path) -> Index {
    let mut chunks = Vec::new();
    let mut total_bytes = 0usize;

    let Ok(entries) = std::fs::read_dir(root) else {
        return Index { chunks, df: HashMap::new(), avg_len: 1.0 };
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.file_name().and_then(|n| n.to_str()).is_some_and(|n| !n.starts_with('.'))
                && p.extension().and_then(|e| e.to_str()).is_some_and(extensao_ok)
        })
        .collect();
    files.sort();

    for path in files.into_iter().take(MAX_NOTES) {
        if total_bytes >= MAX_TOTAL_BYTES {
            break;
        }
        let Some(texto) = ler_texto(&path) else {
            continue;
        };
        total_bytes += texto.len();
        let arquivo = path.file_name().and_then(|n| n.to_str()).unwrap_or("nota");
        let titulo = titulo_de(arquivo, &texto);
        let title_tokens: HashSet<String> = tokenize(&titulo).into_iter().collect();
        for bloco in chunks_of(&texto) {
            let tokens = tokenize(&bloco);
            if tokens.is_empty() {
                continue;
            }
            chunks.push(Chunk { titulo: titulo.clone(), texto: bloco, tokens, title_tokens: title_tokens.clone() });
        }
    }

    let mut df: HashMap<String, usize> = HashMap::new();
    let mut total_tokens = 0usize;
    for chunk in &chunks {
        total_tokens += chunk.tokens.len();
        let unicos: HashSet<&str> = chunk.tokens.iter().map(String::as_str).collect();
        for token in unicos {
            *df.entry(token.to_string()).or_insert(0) += 1;
        }
    }
    let avg_len = if chunks.is_empty() { 1.0 } else { total_tokens as f64 / chunks.len() as f64 };
    Index { chunks, df, avg_len }
}

fn score_chunk(query: &[String], chunk: &Chunk, index: &Index) -> f64 {
    let n = index.chunks.len() as f64;
    let dl = chunk.tokens.len().max(1) as f64;
    let mut tf: HashMap<&str, usize> = HashMap::new();
    for token in &chunk.tokens {
        *tf.entry(token.as_str()).or_insert(0) += 1;
    }
    let mut score = 0.0;
    for termo in query {
        let df = index.df.get(termo).copied().unwrap_or(0) as f64;
        if df <= 0.0 {
            continue;
        }
        let idf = (1.0 + (n - df + 0.5) / (df + 0.5)).ln();
        let f = tf.get(termo.as_str()).copied().unwrap_or(0) as f64;
        let mut s = idf * (f * (K1 + 1.0)) / (f + K1 * (1.0 - B + B * dl / index.avg_len));
        if chunk.title_tokens.contains(termo) {
            s += idf * 1.2;
        }
        score += s;
    }
    score
}

/// Monta o bloco de system prompt com os trechos mais relevantes para `query`,
/// respeitando `budget` (em caracteres, incluindo o cabeçalho). Devolve `None`
/// quando nenhuma nota tem termo em comum com a pergunta.
pub fn context_for(root: &Path, query: &str, budget: usize) -> Option<String> {
    let mut vistos = HashSet::new();
    let query_tokens: Vec<String> = tokenize(query)
        .into_iter()
        .filter(|t| vistos.insert(t.clone()))
        .take(MAX_QUERY_TOKENS)
        .collect();
    if query_tokens.is_empty() {
        return None;
    }

    let index = build_index(root);
    if index.chunks.is_empty() {
        return None;
    }

    let mut ranked: Vec<(f64, usize)> = index
        .chunks
        .iter()
        .enumerate()
        .map(|(i, c)| (score_chunk(&query_tokens, c, &index), i))
        .filter(|(s, _)| *s >= MIN_SCORE)
        .collect();
    ranked.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    ranked.truncate(MAX_CHUNKS);
    if ranked.is_empty() {
        return None;
    }

    let cabecalho = "## Conhecimento local (notas do usuário)\n\
        Trechos das notas locais do usuário mais relevantes para a pergunta atual. \
        Use-os como referência quando ajudarem; se não bastarem, diga o que falta em vez de inventar.";
    let mut usado = cabecalho.chars().count();
    let mut blocos = Vec::new();

    for (_, idx) in ranked {
        let chunk = &index.chunks[idx];
        let bloco = format!("\n\n### {}\n{}", chunk.titulo, chunk.texto.trim());
        let len = bloco.chars().count();
        if usado + len > budget {
            // Tenta aproveitar parte do trecho no espaço que sobrou.
            let disponivel = budget.saturating_sub(usado);
            if !blocos.is_empty() || disponivel < 120 {
                continue;
            }
            let cabeca = format!("\n\n### {}\n", chunk.titulo);
            let sobra = disponivel.saturating_sub(cabeca.chars().count());
            if sobra < 80 {
                continue;
            }
            let texto: String = chunk.texto.chars().take(sobra).collect();
            blocos.push(format!("{cabeca}{texto}…"));
            break;
        }
        usado += len;
        blocos.push(bloco);
        if usado >= budget {
            break;
        }
    }

    if blocos.is_empty() {
        return None;
    }
    Some(format!("{cabecalho}{}", blocos.concat()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root() -> PathBuf {
        // Contador: testes em paralelo no mesmo processo não podem compartilhar a pasta.
        static CONTADOR: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = CONTADOR.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "zahrel-conhecimento-{}-{n}-{}",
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
    fn tokeniza_sem_acento_e_ignora_palavras_vazias() {
        let tokens = tokenize("As classes do Ferreiro Lendário são fortes na forja!");
        assert_eq!(tokens, vec!["classes", "ferreiro", "lendario", "fortes", "forja"]);
        // Texto em NFD (acento separado) também normaliza.
        let nfd = "configurac\u{0327}a\u{0303}o";
        assert_eq!(tokenize(nfd), vec!["configuracao"]);
    }

    #[test]
    fn slug_e_seguro() {
        assert_eq!(slug("Classes do Ferreiro Lendário!"), "classes-do-ferreiro-lendario");
        assert_eq!(slug("???"), "nota");
    }

    #[test]
    fn adiciona_lista_e_remove_nota() {
        let root = temp_root();
        let nota = add_note(&root, "Minha primeira nota", "Conteúdo sobre forja de espadas.").expect("criar nota");
        assert_eq!(nota.arquivo, "minha-primeira-nota.md");
        assert_eq!(nota.titulo, "Minha primeira nota");
        assert_eq!(list_notes(&root).len(), 1);

        // Mesmo título não sobrescreve a anterior.
        let segunda = add_note(&root, "Minha primeira nota", "Outra nota.").expect("segunda nota");
        assert_eq!(segunda.arquivo, "minha-primeira-nota-2.md");
        assert_eq!(list_notes(&root).len(), 2);

        // Remoção não sai da pasta.
        assert!(remove_note(&root, "../fora.md").is_err());
        assert!(remove_note(&root, "nao-existe.md").is_err());
        remove_note(&root, &nota.arquivo).expect("remover");
        assert_eq!(list_notes(&root).len(), 1);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn importa_com_nome_sanitizado_sem_sobrescrever() {
        let root = temp_root();
        let nota = import_note(&root, "../../Classes Lendárias.md", "# Classes\nFerreiro lendário").expect("importar");
        assert_eq!(nota.arquivo, "classes-lendarias.md");
        assert_eq!(nota.titulo, "Classes");
        let de_novo = import_note(&root, "Classes Lendárias.md", "Outro texto").expect("importar de novo");
        assert_eq!(de_novo.arquivo, "classes-lendarias-2.md");
        assert!(import_note(&root, "script.exe", "x").is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn recupera_apenas_o_trecho_relevante() {
        let root = temp_root();
        add_note(
            &root,
            "Receitas de bolo",
            "Bata os ovos com açúcar e farinha. Asse em forno médio por quarenta minutos.",
        )
        .expect("nota bolo");
        add_note(
            &root,
            "Build do ferreiro",
            "Priorize força e vitalidade. A classe ferreiro lendário usa martelo e bigorna.\n\n\
             Na segunda fase, forje a armadura épica antes do chefe da caverna.",
        )
        .expect("nota ferreiro");
        add_note(
            &root,
            "Mercado",
            "Venda minérios de ferro na capital para juntar ouro no começo do jogo.",
        )
        .expect("nota mercado");

        let contexto = context_for(&root, "Como jogar de ferreiro lendário?", 3_000).expect("contexto");
        assert!(contexto.contains("ferreiro lendário"), "contexto: {contexto}");
        assert!(contexto.contains("Build do ferreiro"));
        assert!(!contexto.contains("Bata os ovos"));

        // Pergunta sem nenhum termo em comum não injeta nada.
        assert!(context_for(&root, "xyzabc pergunta sem relação", 3_000).is_none());

        // Respeita o orçamento (cabeçalho incluso).
        let curto = context_for(&root, "ferreiro lendário forja armadura", 600).expect("contexto curto");
        assert!(curto.chars().count() <= 600, "tamanho: {}", curto.chars().count());
        let _ = std::fs::remove_dir_all(root);
    }
}
