"""Run only fixed, resource-limited local converters, without the server environment."""
import os
import resource
import sys

resource.setrlimit(resource.RLIMIT_AS, (384 << 20, 384 << 20))
resource.setrlimit(resource.RLIMIT_CPU, (18, 18))
resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
resource.setrlimit(resource.RLIMIT_NOFILE, (32, 32))
if sys.argv[1] == "pdf":
    cmd = ["/usr/bin/pdftotext", "-layout", "-fixed", "5", "-enc", "UTF-8", "-", "-"]
else:
    cmd = ["/usr/bin/python3", "-I", os.path.join(os.path.dirname(__file__), "program-docx.py")]
os.execve(cmd[0], cmd, {"LANG": "C.UTF-8", "PYTHONUTF8": "1"})
