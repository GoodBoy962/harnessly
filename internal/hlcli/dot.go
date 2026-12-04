package hlcli

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// The hub's Dot: its worker reports the run's result with `dot report`, the one way out a read-only run has.
// The report goes only to this machine's agent (127.0.0.1, its port), with the run's one-time token; the agent hands it
// to the hub, which checks the token and the machine.
//
// The run's variables stand under the runtime's prefix (HARNESS_ or another, internal/hub/dot workerEnv): <p>DOT_RUNID,
// <p>DOT_TOKEN, and <p>DOT_PORT_ENV, the name of the variable the agent put its port in.

const (
	dotRunSuffix   = "DOT_RUNID"
	dotDefaultPort = "AGENT_REPORT_PORT"
)

// dotRun finds the run's id, token and the agent's port in the environment.
func (c *cli) dotRun() (runID, token, port string, err error) {
	environ := c.env.Environ
	if environ == nil {
		environ = os.Environ
	}
	prefix := ""
	for _, kv := range environ() {
		k, v, _ := strings.Cut(kv, "=")
		if strings.HasSuffix(k, dotRunSuffix) && v != "" {
			prefix, runID = strings.TrimSuffix(k, dotRunSuffix), v
			break
		}
	}
	if runID == "" {
		return "", "", "", fmt.Errorf("dot report runs only in a Dot run: no *%s in the environment", dotRunSuffix)
	}
	token = c.env.Getenv(prefix + "DOT_TOKEN")
	portEnv := c.env.Getenv(prefix + "DOT_PORT_ENV")
	if portEnv == "" {
		portEnv = dotDefaultPort
	}
	port = c.env.Getenv(portEnv)
	if n, perr := strconv.Atoi(port); perr != nil || n <= 0 || n > 65535 {
		return "", "", "", fmt.Errorf("dot report runs only in a Dot run: %s holds no port", portEnv)
	}
	if token == "" {
		return "", "", "", fmt.Errorf("dot report runs only in a Dot run: %sDOT_TOKEN is not set", prefix)
	}
	return runID, token, port, nil
}

func (c *cli) dot(args []string) error {
	if len(args) == 0 {
		return usageErr("dot needs a subcommand: report")
	}
	switch args[0] {
	case "report":
		return c.dotReport(args[1:])
	}
	return usageErr("unknown dot command %q", args[0])
}

func (c *cli) dotReport(args []string) error {
	f, err := parseFlags(args, map[string]string{"summary": "summary", "s": "summary", "outcome": "outcome", "body": "body", "error": "error"})
	if err != nil {
		return err
	}
	if len(f.pos) > 0 {
		return usageErr("dot report takes no words besides its options: --summary TEXT [--outcome quiet|urgent] [--body TEXT]")
	}
	summary := strings.TrimSpace(f.values["summary"])
	if summary == "" {
		return usageErr("dot report needs --summary: one line of what the run found")
	}
	outcome := f.values["outcome"]
	switch outcome {
	case "", "quiet", "urgent":
	default:
		return usageErr("--outcome is quiet or urgent")
	}
	runID, token, port, err := c.dotRun()
	if err != nil {
		return err
	}
	body, _ := json.Marshal(map[string]string{"runId": runID, "summary": summary, "outcome": outcome,
		"body": f.values["body"], "error": f.values["error"]})
	req, err := http.NewRequest(http.MethodPost, "http://127.0.0.1:"+port+"/automations/report", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Result-Token", token)
	client := c.env.Client
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	res, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("the machine's agent did not take the report: %w", err)
	}
	defer res.Body.Close()
	answer, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
	if res.StatusCode >= 300 {
		return fmt.Errorf("the machine's agent refused the report (%d): %s", res.StatusCode, strings.TrimSpace(string(answer)))
	}
	if c.json {
		c.out("%s\n", strings.TrimSpace(string(answer)))
		return nil
	}
	c.out("reported\n")
	return nil
}
