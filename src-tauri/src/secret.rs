//! Cofre local da chave NVIDIA.
//!
//! A chave da API nunca vai para `localStorage` nem para um JSON em texto
//! puro. Ela é protegida com o DPAPI do Windows no escopo do usuário atual
//! (`CryptProtectData`/`CryptUnprotectData`): só a mesma conta do Windows, na
//! mesma máquina, consegue abrir o blob. A interface nunca recebe a chave de
//! volta — só sabe se ela existe.
//!
//! A variável de ambiente `NVIDIA_API_KEY`/`ZAHREL_NVIDIA_API_KEY` continua
//! tendo prioridade; nesse caso o arquivo do cofre não é usado.

use std::path::Path;

const KEY_FILE: &str = "nvidia_key.bin";

#[cfg(windows)]
mod dpapi {
    use std::ffi::c_void;
    use std::io;
    use std::ptr;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    // crypt32/kernel32 já fazem parte do Windows; não há crate extra para isso.
    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const DataBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *const c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
        fn CryptUnprotectData(
            p_data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *const c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    fn blob(bytes: &[u8]) -> DataBlob {
        DataBlob { cb_data: bytes.len() as u32, pb_data: bytes.as_ptr() as *mut u8 }
    }

    pub fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
        let mut input = blob(plain);
        let mut output = DataBlob { cb_data: 0, pb_data: ptr::null_mut() };
        let ok = unsafe {
            CryptProtectData(
                &mut input,
                ptr::null(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(format!("o Windows não protegeu a chave: {}", io::Error::last_os_error()));
        }
        let data = unsafe { std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec() };
        unsafe {
            LocalFree(output.pb_data as *mut c_void);
        }
        Ok(data)
    }

    pub fn unprotect(blob_bytes: &[u8]) -> Result<Vec<u8>, String> {
        if blob_bytes.is_empty() {
            return Err("cofre vazio".to_string());
        }
        let mut input = blob(blob_bytes);
        let mut output = DataBlob { cb_data: 0, pb_data: ptr::null_mut() };
        let ok = unsafe {
            CryptUnprotectData(
                &mut input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(format!("o Windows não abriu a chave salva: {}", io::Error::last_os_error()));
        }
        let data = unsafe { std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec() };
        unsafe {
            LocalFree(output.pb_data as *mut c_void);
        }
        Ok(data)
    }
}

#[cfg(not(windows))]
mod dpapi {
    pub fn protect(_plain: &[u8]) -> Result<Vec<u8>, String> {
        Err("o cofre DPAPI só existe no Windows".to_string())
    }

    pub fn unprotect(_blob: &[u8]) -> Result<Vec<u8>, String> {
        Err("o cofre DPAPI só existe no Windows".to_string())
    }
}

/// Lê a chave do cofre. Devolve `None` quando não há arquivo ou ele não abre
/// (chave de outro usuário do Windows, arquivo corrompido etc.).
pub fn load_key(data_dir: &Path) -> Option<String> {
    let blob = std::fs::read(data_dir.join(KEY_FILE)).ok()?;
    let bytes = dpapi::unprotect(&blob).ok()?;
    let key = String::from_utf8(bytes).ok()?.trim().to_string();
    if key.is_empty() {
        None
    } else {
        Some(key)
    }
}

/// Grava a chave protegida. A escrita é feita num temporário e renomeada para
/// não deixar um cofre pela metade se o app fechar no meio.
pub fn save_key(data_dir: &Path, key: &str) -> Result<(), String> {
    std::fs::create_dir_all(data_dir)
        .map_err(|e| format!("não foi possível criar a pasta de dados: {e}"))?;
    let protected = dpapi::protect(key.as_bytes())?;
    let target = data_dir.join(KEY_FILE);
    let temp = data_dir.join(format!("{KEY_FILE}.tmp"));
    std::fs::write(&temp, protected).map_err(|e| format!("não foi possível gravar a chave: {e}"))?;
    std::fs::rename(&temp, &target).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        format!("não foi possível concluir a gravação da chave: {e}")
    })
}

/// Remove a chave salva. Sem arquivo é sucesso (operação idempotente).
pub fn remove_key(data_dir: &Path) -> Result<(), String> {
    match std::fs::remove_file(data_dir.join(KEY_FILE)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("não foi possível remover a chave salva: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> std::path::PathBuf {
        static CONTADOR: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = CONTADOR.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "zahrel-secret-{}-{n}-{}",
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
    fn protege_e_abre_a_chave() {
        let dir = temp_dir();
        let chave = "nvapi-teste-1234567890";
        save_key(&dir, chave).expect("gravar chave");
        assert_eq!(load_key(&dir).as_deref(), Some(chave));

        // O arquivo no disco não é a chave em texto puro.
        let bruto = std::fs::read(dir.join(KEY_FILE)).expect("ler blob");
        assert!(!bruto.windows(chave.len()).any(|janela| janela == chave.as_bytes()));

        remove_key(&dir).expect("remover chave");
        assert!(load_key(&dir).is_none());
        let _ = std::fs::remove_dir_all(dir);
    }
}
