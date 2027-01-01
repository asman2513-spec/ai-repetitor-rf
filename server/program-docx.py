"""Extract paragraphs and table rows from a bounded Word document."""
import io
import sys
import zipfile
from xml.parsers import expat

NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main "
LIMIT = 16_000_000
stack = []
nodes = 0


def reject(*_):
    raise ValueError("invalid document")


def start(tag, attrs):
    global nodes
    nodes += 1
    if len(stack) >= 64 or nodes > 300000 or len(attrs) > 256:
        reject()
    stack.append(tag)


def end(tag):
    stack.pop()
    if tag == NS + "p":
        print(" " if NS + "tr" in stack else "", end=" " if NS + "tr" in stack else "\n")
    elif tag == NS + "tc":
        print("    ", end="")
    elif tag == NS + "tr":
        print()


def text(content):
    if stack and stack[-1] == NS + "t":
        print(content, end="")


parser = expat.ParserCreate(namespace_separator=" ")
parser.StartDoctypeDeclHandler = reject
parser.EntityDeclHandler = reject
parser.ExternalEntityRefHandler = reject
parser.StartElementHandler = start
parser.EndElementHandler = end
parser.CharacterDataHandler = text
raw = sys.stdin.buffer.read(20_000_001)
if len(raw) > 20_000_000:
    reject()
with zipfile.ZipFile(io.BytesIO(raw)) as archive:
    entries = archive.namelist()
    if len(entries) > 2048 or entries.count("word/document.xml") != 1:
        reject()
    with archive.open("word/document.xml") as stream:
        size = 0
        while chunk := stream.read(65536):
            size += len(chunk)
            if size > LIMIT:
                reject()
            parser.Parse(chunk, False)
        parser.Parse(b"", True)
