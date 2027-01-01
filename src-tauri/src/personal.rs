use std::{collections::HashMap, fs, io::Write};
use tauri::{ipc::Response, AppHandle};

const ERROR: &str = "Не удалось выполнить локальную операцию.";

#[cfg(windows)]
fn protect(bytes: &mut [u8], encrypt: bool) -> Result<Vec<u8>, ()> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
    let input = CRYPT_INTEGER_BLOB { cbData: bytes.len() as u32, pbData: bytes.as_mut_ptr() };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    // DPAPI allocates the result with LocalAlloc. No machine-wide or interactive access.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(&input, null(), null(), null_mut(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptUnprotectData(&input, null_mut(), null(), null_mut(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        };
        if ok == 0 { return Err(()); }
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        Ok(result)
    }
}

#[tauri::command]
pub fn save_mode(app: AppHandle, data: Option<String>) -> Result<(), &'static str> {
    let path = super::data_dir(&app).map_err(|_| ERROR)?.join("mode.dat");
    let Some(value) = data else {
        return match fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(ERROR),
            _ => Ok(()),
        };
    };
    if value.len() > 32768 { return Err(ERROR); }
    let bytes = value.into_bytes();
    #[cfg(windows)]
    let bytes = protect(&mut {bytes}, true).map_err(|_| ERROR)?;
    let temp = path.with_extension(super::hex(&super::random_bytes().map_err(|_| ERROR)?));
    let mut opts = fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.write(true).create_new(true).open(&temp).map_err(|_| ERROR)?;
    let result = file.write_all(&bytes).and_then(|_| file.sync_all());
    drop(file);
    if result.and_then(|_| fs::rename(&temp, path)).is_err() {
        let _ = fs::remove_file(temp);
        return Err(ERROR);
    }
    Ok(())
}

#[tauri::command]
pub fn load_mode(app: AppHandle) -> Result<Option<String>, &'static str> {
    let path = super::data_dir(&app).map_err(|_| ERROR)?.join("mode.dat");
    let bytes = match fs::read(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Ok(data) if !data.is_empty() && data.len() < 65536 => data,
        _ => return Err(ERROR),
    };
    #[cfg(windows)]
    let bytes = protect(&mut {bytes}, false).map_err(|_| ERROR)?;
    String::from_utf8(bytes).map(Some).map_err(|_| ERROR)
}

#[tauri::command]
pub async fn provider_post(app: AppHandle, url: String, headers: HashMap<String,String>, body: Vec<u8>) -> Result<Response, &'static str> {
    let saved = load_mode(app)?.ok_or(ERROR)?;
    let cfg: serde_json::Value = serde_json::from_str(&saved).map_err(|_| ERROR)?;
    let target = tauri::Url::parse(&url).map_err(|_| ERROR)?;
    let host = target.host_str().ok_or(ERROR)?.trim_end_matches('.');
    let local = matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    let llm = cfg["base"].as_str().is_some_and(|base| url == format!("{base}/chat/completions"));
    let speech = match cfg["speech"].as_str() {
        Some("local") => local && ["whisper","piper"].iter().any(|k| cfg[*k] == url.as_str() || cfg[*k] == url.trim_end_matches('/')),
        Some("yandex") => matches!(host,"tts.api.cloud.yandex.net" | "stt.api.cloud.yandex.net") && target.port().is_none(),
        _ => false
    };
    if !(llm || speech) || !target.username().is_empty() || target.password().is_some()
        || !(target.scheme()=="https" || (local && target.scheme()=="http"))
        || super::servers().iter().any(|s| s.starts_with("https://") && s.trim_start_matches("https://")==host)
        || body.len()>4_000_000 { return Err(ERROR); }
    let mut lines = String::new();
    for (name,value) in headers {
        if !matches!(name.as_str(),"Authorization"|"Content-Type"|"X-Audio-Format"|"X-Sample-Rate")
            || value.chars().any(char::is_control) {return Err(ERROR);}
        lines.push_str(&format!("{name}: {value}\r\n"));
    }
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || post(target,lines,body))
        .await.map_err(|_| ERROR)?.map(Response::new).map_err(|_| ERROR);
    #[cfg(not(windows))]
    Err(ERROR)
}

#[cfg(windows)]
fn post(url:tauri::Url, headers:String, body:Vec<u8>) -> Result<Vec<u8>,()> {
    use std::{ffi::c_void,ptr::{null,null_mut}};
    use windows_sys::Win32::Networking::WinHttp::*;
    struct Handle(*mut c_void);
    impl Drop for Handle {
        fn drop(&mut self) { unsafe { WinHttpCloseHandle(self.0); } }
    }
    fn checked(h:*mut c_void)->Result<Handle,()> {
        if h.is_null(){Err(())}else{Ok(Handle(h))}
    }
    fn wide(s:&str)->Vec<u16>{s.encode_utf16().chain([0]).collect()}
    let host = wide(url.host_str().ok_or(())?);
    let path = wide(&format!("{}{}",url.path(),url.query().map(|q|format!("?{q}")).unwrap_or_default()));
    let flags = if url.scheme()=="https" { WINHTTP_FLAG_SECURE } else {0};
    // Synchronous handles stay on one blocking worker. No redirects, cookies or automatic authentication.
    unsafe {
        let session = checked(WinHttpOpen(wide("AIRF").as_ptr(),WINHTTP_ACCESS_TYPE_NO_PROXY,null(),null(),0))?;
        if WinHttpSetTimeouts(session.0,8000,10000,30000,95000)==0 {return Err(());}
        let connection = checked(WinHttpConnect(session.0,host.as_ptr(),url.port_or_known_default().ok_or(())?,0))?;
        let request = checked(WinHttpOpenRequest(connection.0,wide("POST").as_ptr(),path.as_ptr(),null(),null(),null_mut(),flags))?;
        let mut disabled:u32 = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
        if WinHttpSetOption(request.0,WINHTTP_OPTION_DISABLE_FEATURE,(&mut disabled as *mut u32).cast(),4)==0
          || WinHttpSendRequest(request.0,wide(&headers).as_ptr(),u32::MAX,body.as_ptr().cast(),body.len() as u32,body.len() as u32,0)==0
          || WinHttpReceiveResponse(request.0,null_mut())==0 {return Err(());}
        let mut status = 0u32;
        let mut size = 4;
        if WinHttpQueryHeaders(request.0,WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,null(),(&mut status as *mut u32).cast(),&mut size,null_mut())==0
           || !(200..300).contains(&status) {return Err(());}
        let mut result = Vec::new();
        let mut buf = [0u8;16384];
        loop {
            let mut n = 0;
            if WinHttpReadData(request.0,buf.as_mut_ptr().cast(),buf.len() as u32,&mut n)==0 {return Err(());}
            if n==0 {return Ok(result);}
            if result.len()+n as usize > 8_000_000 {return Err(());}
            result.extend_from_slice(&buf[..n as usize]);
        }
    }
}

#[cfg(all(test, windows))]
#[test]
fn dpapi_round_trip() {
    let mut sample = super::random_bytes().unwrap();
    let mut encrypted = protect(&mut sample, true).unwrap();
    assert!(encrypted.as_slice() != sample);
    assert!(protect(&mut encrypted, false).unwrap().as_slice() == sample);
}
