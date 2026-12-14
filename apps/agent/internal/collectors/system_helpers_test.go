package collectors

import (
	"os"
	"path/filepath"
	"testing"
)

func mkdirTest(t *testing.T, root, relative string) error {
	t.Helper()
	return os.MkdirAll(filepath.Join(root, relative), 0o755)
}
