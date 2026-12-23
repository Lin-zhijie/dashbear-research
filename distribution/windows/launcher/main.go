package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
)

func main() {
	os.Exit(run())
}

func run() int {
	executable, err := os.Executable()
	if err != nil {
		fmt.Fprintf(os.Stderr, "dashbear: 无法定位启动器路径: %v\n", err)
		return 1
	}

	cliDir := filepath.Dir(executable)
	script := filepath.Join(cliDir, "dashbear.cjs")
	node := filepath.Join(cliDir, "..", "..", "runtime", "node.exe")
	if err := requireFile(script); err != nil {
		fmt.Fprintf(os.Stderr, "dashbear: 无法读取 CLI 脚本 %s: %v\n", script, err)
		return 1
	}
	if err := requireFile(node); err != nil {
		fmt.Fprintf(os.Stderr, "dashbear: 无法读取 Node 运行时 %s: %v\n", node, err)
		return 1
	}

	interrupts := make(chan os.Signal, 1)
	signal.Notify(interrupts, os.Interrupt)
	defer signal.Stop(interrupts)

	cmd := exec.Command(node, append([]string{script}, os.Args[1:]...)...)
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	err = cmd.Run()
	if err == nil {
		return 0
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) && exitErr.ExitCode() >= 0 {
		return exitErr.ExitCode()
	}
	fmt.Fprintf(os.Stderr, "dashbear: 无法启动 Node 运行时 %s: %v\n", node, err)
	return 1
}

func requireFile(name string) error {
	info, err := os.Stat(name)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("不是普通文件")
	}
	return nil
}
