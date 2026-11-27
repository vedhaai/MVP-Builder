import { useState } from "react";
import { Alert } from "../components/Alert";
import { AppShell } from "../components/AppShell";
import { Avatar } from "../components/Avatar";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { Field } from "../components/Field";
import { List, ListRow } from "../components/ListRow";
import { MediaCard } from "../components/MediaCard";
import { Modal } from "../components/Modal";
import { ProgressBar } from "../components/ProgressBar";
import { SearchField } from "../components/SearchField";
import { Segmented } from "../components/Segmented";
import { StatCard } from "../components/StatCard";
import { Switch } from "../components/Switch";
import { Timeline } from "../components/Timeline";

type View = "all" | "tasks" | "notes";

/**
 * Every component in one place. Copy from here instead of inventing new ones; the coder and the
 * reviewer open /styleguide in both themes and at phone width to judge the design system itself.
 */
export function StyleGuide() {
  const [view, setView] = useState<View>("all");
  const [on, setOn] = useState(true);
  const [open, setOpen] = useState(false);
  return (
    <AppShell>
      <div className="stack stack-lg">
        <div className="hero-card stack stack-sm">
          <h1>Style guide</h1>
          <p>The components this app is built from, in the current theme.</p>
        </div>

        <Card title="Buttons and badges">
          <div className="row">
            <Button>Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Delete</Button>
            <Button busy>Saving</Button>
            <Badge>New</Badge>
            <Badge tone="success">Done</Badge>
            <Badge tone="warning">Pending</Badge>
            <Badge tone="danger">Failed</Badge>
          </div>
        </Card>

        <div className="grid">
          <StatCard label="Open items" value="12" icon="records" hint="3 due today" trend={{ value: "12%", direction: "up" }} />
          <StatCard label="Completed" value="48" icon="chart" hint="This month" trend={{ value: "8%", direction: "up" }} />
          <StatCard label="Overdue" value="3" icon="bell" hint="Needs attention" trend={{ value: "10%", direction: "down" }} />
        </div>

        <DataTable
          label="Sample records"
          toolbar={
            <>
              <SearchField label="Search records" />
              <Segmented
                label="Status"
                value={view}
                onChange={setView}
                options={[
                  { value: "all", label: "All" },
                  { value: "tasks", label: "Active" },
                  { value: "notes", label: "Archived" },
                ]}
              />
            </>
          }
          columns={[
            {
              key: "name",
              header: "Name",
              render: (r) => (
                <span className="cell-person">
                  <Avatar name={r.name} size="sm" />
                  <span>
                    <strong>{r.name}</strong>
                    <span className="muted text-sm">{r.owner}</span>
                  </span>
                </span>
              ),
            },
            { key: "status", header: "Status", render: (r) => <Badge tone={r.tone}>{r.status}</Badge> },
            { key: "updated", header: "Updated" },
          ]}
          rows={[
            { id: "1", name: "Vendor list", owner: "Operations", status: "Draft", tone: undefined, updated: "1 day ago" },
            { id: "2", name: "Office lease", owner: "Legal", status: "Active", tone: "success" as const, updated: "3 days ago" },
            { id: "3", name: "Q3 budget", owner: "Finance", status: "Overdue", tone: "danger" as const, updated: "2 hours ago" },
          ]}
          rowKey={(r) => r.id}
          actions={() => (
            <Button variant="ghost" small>
              Open
            </Button>
          )}
          empty={<EmptyState title="No records yet">Create the first one to see it here.</EmptyState>}
        />

        <Card title="Forms">
          <div className="stack">
            <SearchField label="Search" />
            <Field label="Email" type="email" hint="We only use this to sign you in." />
            <Field label="Password" type="password" error="Use at least 8 characters." />
            <Switch label="Email me a weekly summary" checked={on} onChange={setOn} />
            <Segmented
              label="View"
              value={view}
              onChange={setView}
              options={[
                { value: "all", label: "All" },
                { value: "tasks", label: "Tasks" },
                { value: "notes", label: "Notes" },
              ]}
            />
          </div>
        </Card>

        <div className="grid">
          <Card title="List">
            <List label="People">
              <ListRow leading={<Avatar name="Ada Lovelace" />} title="Ada Lovelace" subtitle="Owner" trailing={<Badge tone="success">Active</Badge>} />
              <ListRow leading={<Avatar name="Grace Hopper" />} title="Grace Hopper" subtitle="Member" trailing={<Badge>Invited</Badge>} />
            </List>
          </Card>
          <Card title="Timeline">
            <Timeline
              label="Today"
              items={[
                { id: "1", title: "Review the draft", detail: "Marketing site", time: "9am", status: "done" },
                { id: "2", title: "Send the invoice", detail: "Due Friday", time: "2pm", status: "waiting" },
              ]}
            />
          </Card>
        </div>

        <Card title="Progress">
          <ProgressBar label="Profile completed" value={70} />
        </Card>

        <div className="grid">
          <MediaCard title="Image card" meta="With no image it shows the accent field." action={<Button small>Open</Button>} />
          <Card title="Feedback">
            <div className="stack">
              <Alert tone="success">Saved. Your changes are live.</Alert>
              <Alert tone="error">We could not save. Check your connection and try again.</Alert>
              <Button variant="secondary" onClick={() => setOpen(true)}>
                Open dialog
              </Button>
            </div>
          </Card>
        </div>

        <EmptyState title="Nothing here yet" action={<Button small>Create the first one</Button>}>
          An empty state says what this is for and offers the next step.
        </EmptyState>
      </div>
      <Modal open={open} title="Delete this item?" onClose={() => setOpen(false)}>
        <p className="muted">This cannot be undone.</p>
      </Modal>
    </AppShell>
  );
}
