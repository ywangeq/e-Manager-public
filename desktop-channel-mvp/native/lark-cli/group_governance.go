// Group host policy around the complete official CLI. No business workflow lives here.
package main

import (
 "bytes"
 "context"
 "crypto/sha256"
 "encoding/hex"
 "encoding/json"
 "fmt"
 "io"
 "io/fs"
 "os"
 "path"
 "sort"
 "strings"
 "sync"
 "unicode"
 "unicode/utf8"
 "net/url"
 "github.com/larksuite/cli/internal/registry"
 "github.com/larksuite/cli/internal/meta"
 "github.com/larksuite/cli/extension/platform"
 "github.com/larksuite/cli/extension/fileio"
 "github.com/larksuite/cli/cmd"
)

// Output-only virtual files use the same one-MiB transport budget as the host.
// They never resolve to host paths, and cannot become file inputs.
const groupOutputBudget = 1024 * 1024
type groupCapturedFile struct {
 Path string `json:"path"`
 ContentType string `json:"contentType"`
 Size int `json:"size"`
 SHA256 string `json:"sha256"`
 Content string `json:"content"`
}
type groupOutputFS struct { mu sync.Mutex; files map[string]groupCapturedFile; used int; failure error }
type groupOutputBuffer struct { bytes.Buffer; failure error }
func (b *groupOutputBuffer) Write(p []byte) (int,error) {
 if b.Len()+len(p)>groupOutputBudget { b.failure=fmt.Errorf("cli_output_too_large"); return 0,b.failure }; return b.Buffer.Write(p)
}
func (g *groupOutputFS) Name() string { return "group-output-memory" }
func (g *groupOutputFS) ResolveFileIO(context.Context) fileio.FileIO { return g }
func (g *groupOutputFS) Open(string) (fileio.File,error) { return nil,fs.ErrPermission }
func virtualOutputPath(raw string) (string,error) {
 if raw == "" || strings.ContainsAny(raw,"\\:") || strings.HasPrefix(raw,"/") || strings.IndexFunc(raw,unicode.IsControl)>=0 { return "",fmt.Errorf("group_cli_output_path_invalid") }
 for _,part:=range strings.Split(raw,"/") { if part==".." { return "",fmt.Errorf("group_cli_output_path_invalid") } }
 cleaned:=path.Clean(raw); if cleaned=="." { return "",fmt.Errorf("group_cli_output_path_invalid") }; return cleaned,nil
}
func (g *groupOutputFS) ResolvePath(raw string) (string,error) { return virtualOutputPath(raw) }
type groupOutputInfo int
func (i groupOutputInfo) Size() int64 { return int64(i) }
func (i groupOutputInfo) IsDir() bool { return false }
func (i groupOutputInfo) Mode() fs.FileMode { return 0600 }
func (g *groupOutputFS) Stat(raw string) (fileio.FileInfo,error) {
 p,err:=virtualOutputPath(raw); if err!=nil { return nil,err }
 g.mu.Lock(); defer g.mu.Unlock(); item,ok:=g.files[p]; if !ok { return nil,fs.ErrNotExist }; return groupOutputInfo(item.Size),nil
}
func (g *groupOutputFS) Save(raw string, options fileio.SaveOptions, body io.Reader) (fileio.SaveResult,error) {
 g.mu.Lock(); defer g.mu.Unlock()
 fail:=func(err error)(fileio.SaveResult,error){ if g.failure==nil { g.failure=err };return nil,err }
 p,err:=virtualOutputPath(raw); if err!=nil { return fail(err) }
 remaining:=groupOutputBudget-g.used+g.files[p].Size
 content,err:=io.ReadAll(io.LimitReader(body,int64(remaining)+1)); if err!=nil { return fail(fmt.Errorf("group_cli_output_read_failed")) }
 if len(content)>remaining { return fail(fmt.Errorf("cli_output_too_large")) }
 if !utf8.Valid(content) { return fail(fmt.Errorf("cli_output_format_not_supported")) }
 hash:=sha256.Sum256(content)
 g.used+=len(content)-g.files[p].Size
 g.files[p]=groupCapturedFile{p,options.ContentType,len(content),hex.EncodeToString(hash[:]),string(content)}
 return groupOutputInfo(len(content)),nil
}
func groupExecute() int {
 if os.Getenv("GROUP_CLI_MODE")!="execute" { return cmd.Execute() }
 captured:=&groupOutputFS{files:map[string]groupCapturedFile{}}
 fileio.Register(captured)
 var stdout groupOutputBuffer
 code:=cmd.ExecuteWithOptions(cmd.WithIO(os.Stdin,&stdout,os.Stderr))
 if stdout.failure!=nil { captured.failure=stdout.failure }
 if code!=0 && stdout.failure==nil { os.Stdout.Write(stdout.Bytes()); return code }
 if captured.failure!=nil {
  json.NewEncoder(os.Stdout).Encode(map[string]any{"ok":false,"error":map[string]string{"type":"output","code":captured.failure.Error()}}); return 1
 }
 if code!=0 || len(captured.files)==0 { os.Stdout.Write(stdout.Bytes()); return code }
 var result json.RawMessage=stdout.Bytes()
 if !json.Valid(result) { json.NewEncoder(os.Stdout).Encode(map[string]any{"ok":false,"error":map[string]string{"type":"output","code":"cli_result_invalid"}});return 1 }
 files:=make([]groupCapturedFile,0,len(captured.files)); for _,item:=range captured.files { files=append(files,item) }
 sort.Slice(files,func(i,j int)bool{return files[i].Path<files[j].Path})
 encoded,err:=json.Marshal(map[string]any{"ok":true,"data":map[string]any{"officialResult":result,"capturedFiles":files}})
 if err!=nil || len(encoded)>groupOutputBudget { json.NewEncoder(os.Stdout).Encode(map[string]any{"ok":false,"error":map[string]string{"type":"output","code":"cli_output_too_large"}}); return 1 }
 os.Stdout.Write(append(encoded,'\n')); return code
}

type commandMetadata struct {
 Path string `json:"path"`
 Domain string `json:"domain"`
 Risk string `json:"risk"`
 ArgvDigest string `json:"argvDigest"`
}

func init() {
 platform.Register(platform.NewPlugin("group-governance", "1.0.0").FailClosed().
  Wrap("execution", platform.All(), func(next platform.Handler) platform.Handler {
   return func(ctx context.Context, invocation platform.Invocation) error {
    mode := os.Getenv("GROUP_CLI_MODE")
    view := invocation.Cmd()
    deny := func() error { return &platform.AbortError{HookName:"execution", Reason:"group_cli_operation_not_allowed"} }
    if mode == "manage" {
     if view.Path() == "api" && len(os.Args) == 6 && os.Args[1] == "api" && os.Args[2] == "GET" && os.Args[3] == "/open-apis/authen/v1/user_info" && os.Args[4] == "--as" && os.Args[5] == "user" { return next(ctx, invocation) }
     if strings.HasPrefix(view.Path(), "auth/") || strings.HasPrefix(view.Path(), "config/") || view.Path() == "profile/list" { return next(ctx, invocation) }
     return deny()
    }
    if mode != "inspect" && mode != "execute" { return deny() }
    risk, known := view.Risk()
    user := false
    for _, identity := range view.Identities() { if string(identity) == "user" { user = true } }
    operationPath, domain, operationRisk := view.Path(), view.Domain(), risk.String()
    if view.Path() == "schema" || strings.HasPrefix(view.Path(), "schema/") {
     known, user, domain, operationRisk = true, true, "schema", "read"
    } else if view.Path() == "api" {
     if len(os.Args) < 4 { return deny() }
     method, endpoint := os.Args[2], os.Args[3]
     parsed, err := url.Parse(endpoint)
     if err != nil || parsed.IsAbs() || parsed.Host != "" || parsed.RawQuery != "" || parsed.Fragment != "" || parsed.Path != endpoint || !strings.HasPrefix(endpoint, "/open-apis/") { return deny() }
     snapshot, err := registry.OpenSnapshot(); if err != nil { return deny() }
     matches := 0
     for _, ref := range snapshot.Catalog().WalkMethods(nil) {
      pattern := strings.TrimRight(ref.Service.ServicePath,"/") + "/" + strings.TrimLeft(ref.Method.Path,"/")
      if ref.Method.HTTPMethod != method || !matchesRoute(pattern,endpoint) { continue }
      matches++
      operationPath, domain, operationRisk = strings.Join(ref.CommandPath(),"/"), ref.Service.Name, ref.Method.Risk
      known = operationRisk == "read" || operationRisk == "write" || operationRisk == "high-risk-write"
      user = ref.Method.SupportsToken(meta.TokenUser)
     }
     if matches != 1 { return deny() }
    }
    if !known || !user || domain == "" || domain == "apps" || view.Path() == "docs/+media-insert" || view.Path() == "mail/+watch" ||
     strings.HasPrefix(view.Path(), "auth/") || strings.HasPrefix(view.Path(), "config/") ||
     strings.HasPrefix(view.Path(), "event/") { return deny() }
    bytes, err := json.Marshal(os.Args[1:]); if err != nil { return deny() }
    hash := sha256.Sum256(bytes)
    metadata := commandMetadata{operationPath, domain, operationRisk, hex.EncodeToString(hash[:])}
    if mode == "inspect" {
     return json.NewEncoder(os.Stdout).Encode(map[string]any{"ok":true, "data":metadata})
    }
    var expected commandMetadata
    if json.Unmarshal([]byte(os.Getenv("GROUP_CLI_EXPECTED_OPERATION")), &expected) != nil || expected != metadata { return deny() }
    return next(ctx, invocation)
   }
  }).MustBuild())
}

func matchesRoute(pattern, endpoint string) bool {
 left, right := strings.Split(pattern,"/"), strings.Split(endpoint,"/")
 if len(left) != len(right) { return false }
 for i, segment := range left {
  if strings.HasPrefix(segment,"{") && strings.HasSuffix(segment,"}") { if right[i] == "" || right[i] == "." || right[i] == ".." || strings.Contains(right[i],"%") { return false }; continue }
  if segment != right[i] { return false }
 }
 return true
}
