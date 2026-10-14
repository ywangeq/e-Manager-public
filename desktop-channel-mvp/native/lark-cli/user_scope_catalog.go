// Static build-time projection of the frozen official auth domain resolver.
// No CLI execution, configuration, Factory, network, or credential access.
package main

import (
	"encoding/json"
	"os"
	"slices"
	"sort"

	"github.com/larksuite/cli/internal/core"
	"github.com/larksuite/cli/internal/registry"
	"github.com/larksuite/cli/shortcuts"
)

func main() {
	snapshot, err := registry.OpenSnapshot()
	if err != nil {
		panic(err)
	}
	catalog := snapshot.Catalog()
	registered := shortcuts.AllShortcuts()
	domains := map[string]bool{}
	for _, name := range snapshot.Names() {
		domains[name] = true
	}
	for _, sc := range registered {
		domains[sc.Service] = true
	}
	type domain struct {
		ID     string   `json:"id"`
		Scopes []string `json:"scopes"`
	}
	result := []domain{}
	for name := range domains {
		if registry.HasAuthDomain(name) || !shortcuts.IsShortcutServiceAvailable(name, core.BrandFeishu) {
			continue
		}
		scopes := map[string]bool{}
		for _, scope := range registry.CollectScopesForProjects(catalog, []string{name}, "user") {
			scopes[scope] = true
		}
		children := append([]string{name}, registry.GetAuthChildren(name)...)
		for _, sc := range registered {
			if !slices.Contains(children, sc.Service) || !shortcuts.IsShortcutServiceAvailable(sc.Service, core.BrandFeishu) {
				continue
			}
			if len(sc.AuthTypes) > 0 && !slices.Contains(sc.AuthTypes, "user") {
				continue
			}
			for _, scope := range sc.DeclaredScopesForIdentity("user") {
				scopes[scope] = true
			}
		}
		values := []string{}
		for scope := range scopes {
			values = append(values, scope)
		}
		sort.Strings(values)
		if len(values) > 0 {
			result = append(result, domain{name, values})
		}
	}
	sort.Slice(result, func(i, j int) bool { return result[i].ID < result[j].ID })
	if err := json.NewEncoder(os.Stdout).Encode(result); err != nil {
		panic(err)
	}
}
