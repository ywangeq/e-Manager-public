package main

import (
 "errors"
 "io/fs"
 "strings"
 "testing"
 "github.com/larksuite/cli/extension/fileio"
)

func TestGroupOutputBoundary(t *testing.T) {
 g:=&groupOutputFS{files:map[string]groupCapturedFile{}}
 for _,p:=range []string{"../secret","/etc/passwd","C:\\secret","a/../b","."} {
  if _,err:=g.ResolvePath(p);err==nil { t.Fatalf("accepted host/traversal path %q",p) }
 }
 if _,err:=g.Open("minutes/token/transcript.txt");!errors.Is(err,fs.ErrPermission) { t.Fatal("file inputs must stay disconnected") }
 p:="minutes/token/transcript.txt"
 if _,err:=g.Stat(p);!errors.Is(err,fs.ErrNotExist) { t.Fatal("official output existence probe must see missing virtual file") }
 saved,err:=g.Save(p,fileio.SaveOptions{ContentType:"text/plain"},strings.NewReader("会议正文"))
 if err!=nil || saved.Size()!=12 || g.files[p].Content!="会议正文" { t.Fatalf("output capture failed: %v",err) }
 if _,err:=g.Open(p);!errors.Is(err,fs.ErrPermission) { t.Fatal("captured output must not become input") }
 if _,err:=g.Save("other.txt",fileio.SaveOptions{},strings.NewReader(strings.Repeat("x",groupOutputBudget)));err==nil || g.failure==nil { t.Fatal("swallowed upstream save failures must be retained") }
 if _,ok:=g.files["other.txt"];ok { t.Fatal("failed output must not be published") }
}

func TestGroupOutputUTF8(t *testing.T) {
 g:=&groupOutputFS{files:map[string]groupCapturedFile{}}
 if _,err:=g.Save("binary",fileio.SaveOptions{},strings.NewReader(string([]byte{255})));err==nil || g.failure==nil { t.Fatal("binary must not masquerade as text") }
}

func TestGroupOutputStdoutBudget(t *testing.T) {
 var b groupOutputBuffer
 if _,err:=b.Write([]byte(strings.Repeat("x",groupOutputBudget+1)));err==nil || b.Len()!=0 || b.failure==nil { t.Fatal("official stdout must remain bounded before process exit") }
}
