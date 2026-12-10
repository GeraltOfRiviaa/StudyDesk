# StudyDesk

StudyDesk is a modular workspace for students to organize study material, plan their time, and test what they know.

![React](https://img.shields.io/badge/frontend-React-149eca)
![FastAPI](https://img.shields.io/badge/API-FastAPI-009688)
![MongoDB](https://img.shields.io/badge/database-MongoDB-138653)
![Docker Compose](https://img.shields.io/badge/local%20development-Docker%20Compose-2496ed)

[Open StudyDesk](https://studydesk.kube.sspu-opava.cz/)

<img width="2525" height="1312" alt="hero" src="https://github.com/user-attachments/assets/b9f10985-638e-4e0b-a2b5-e462f2e03c3d" />

## About the project

Study notes, handouts, deadlines, and practice tests often end up scattered across different tools. StudyDesk gives students one workspace where those materials can be organized together and opened in context.

The **Library** is the central browser for everything you own. The **Dashboard** is a personal layout of movable, resizable containers that show a filtered list, calendar, catalog, or shortcut. Use tags to group material by subject and bidirectional links to connect related items, such as a lecture note, its slides, and a practice test.

## Features

- **Dashboard** — Arrange Table, Catalog, Calendar, and Single-item containers and save layouts for different screen sizes.
- **Library** — Find items by title, type, or tag, sort your collection, and apply actions to several items at once.
- **Markdown notes** — Write and edit notes in the app and read the formatted result.
- **Files** — Upload, preview, and download PDFs, PNGs, and JPEGs. Give files readable titles and connect them to related study material.
- **Forms and self-tests** — Build questions, take timed or untimed tests, review answers, and follow your scores over time.
- **Calendar, events, and reminders** — Plan one-time or repeating events, skip individual dates in a series, and receive reminders while StudyDesk is open in a visible, signed-in tab.
- **Tags and connections** — Organize related material with colored tags and open linked items from either end of a connection.
- **User accounts** — Register and sign in with a password to access your own workspace.

## Screenshots



<img width="2524" height="1308" alt="dashboard" src="https://github.com/user-attachments/assets/835fc606-f26a-48f9-bc06-58488bc7590b" />


<img width="2524" height="1308" alt="library" src="https://github.com/user-attachments/assets/46adabb2-fdc5-473b-8b86-950c6693489f" />


<img width="2524" height="1307" alt="notes" src="https://github.com/user-attachments/assets/e9507978-cc13-465b-b466-961ffc5f589b" />


<img width="2523" height="1308" alt="forms" src="https://github.com/user-attachments/assets/c20afba4-c6ba-41a0-9f16-580bcc01f514" />

<img width="2522" height="1307" alt="calendar" src="https://github.com/user-attachments/assets/82258755-c397-495b-8153-ca0ded37ba95" />


See the [screenshot checklist](docs/screenshots/README.md) and [design references](docs/design/README.md).

## Technology stack

| Layer | Technologies |
| --- | --- |
| Frontend | React, Vite, Tailwind CSS, shadcn/ui, React Router, TanStack Query |
| Backend | FastAPI, Pydantic, Uvicorn, async PyMongo |
| Database | MongoDB |
| Infrastructure | Docker Compose for development, NGINX and Kubernetes for production, GitHub Actions for image publishing |

## Getting started

Install Docker Desktop in Linux container mode with Docker Compose 2.24 or newer. The secret-generator command below uses Python. The backend runs Python 3.12 inside Docker.

1. Clone the repository and enter it.

   ```text
   git clone https://github.com/GeraltOfRiviaa/StudyDesk.git
   cd StudyDesk
   ```

2. Copy `.env.example` to `.env.local` using `Copy-Item .env.example .env.local` in PowerShell or `cp .env.example .env.local` in Bash. Generate a signing secret and paste it into the `JWT_SECRET` field in `.env.local`.

   ```text
   python -c "import secrets; print(secrets.token_hex(32))"
   ```

3. Start the services from the repository root.

   ```text
   docker compose -f docker-compose.dev.yml watch
   ```

4. Open [StudyDesk on localhost](http://localhost:5173) and create an account.

See the [development guide](docs/development.md) for service URLs, Codespaces, and troubleshooting, and the [configuration guide](docs/configuration.md) for environment settings.

## Documentation

- **Start here** — [Documentation index](docs/README.md)
- **Develop and verify** — [Development](docs/development.md), [configuration](docs/configuration.md), [testing](docs/testing.md)
- **Understand the application** — [Architecture](docs/architecture.md), [database schema](docs/database-schema.md), [security](docs/security.md), [feature guides](docs/README.md#features)
- **Deploy** — [Production deployment](docs/deployment.md)
- **Explore the design and history** — [Mockups and diagrams](docs/design/README.md), [development records](docs/README.md#history-and-visuals)

## Author

Samuel Svoboda · IT3 · SŠPU
