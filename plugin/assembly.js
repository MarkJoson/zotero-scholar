// Host adapters share one instance. Registration order is explicit here.
import * as core from "./core/index.ts"
import workers from "scholar:workers"
import installIcons from "./src/icons.js"
import installPapers from "./src/papers.js"
import installUsage from "./src/usage.js"
import installStore from "./src/store.js"
import installColumns from "./src/columns.js"
import installRuntime from "./src/runtime.js"
import installFiles from "./src/files.js"
import installContext from "./src/context.js"
import installMcp from "./src/mcp.js"
import installBridge from "./src/bridge.js"
import installNoteReceipts from "./src/note-receipts.js"
import installChanges from "./src/changes.js"
import installAgents from "./src/agents.js"
import installResearch from "./src/research.js"
import installManaged from "./src/managed.js"
import installEvents from "./src/events.js"
import installModels from "./src/models.js"
import installUi from "./src/ui.js"
import installCredentials from "./src/credentials.js"
import installConfig from "./src/config.js"
import installControls from "./src/controls.js"
import installSettings from "./src/settings.js"
import installLibrary from "./src/library.js"
import installArxiv from "./src/arxiv.js"
import installCatalog from "./src/catalog.js"
import installAnchors from "./src/anchors.js"
import installStudy from "./src/study.js"
import installTranslator from "./src/translator.js"
import installPdfSource from "./src/pdf-source.js"
import installGuidance from "./src/guidance.js"
import installAgentTurn from "./src/agent-turn.js"
import installProject from "./src/project.js"
import installTranslationAgent from "./src/translation-agent.js"
import installChoiceCards from "./src/choice-cards.js"
import installArxivCard from "./src/arxiv-card.js"
import installMarginAgent from "./src/margin-agent.js"
import installMigrationFiles from "./src/migration-files.js"
import installAlignment from "./src/alignment.js"
import installMigrationTools from "./src/migration-tools.js"
import installMigrationMarks from "./src/migration-marks.js"
import installMigrationNotes from "./src/migration-notes.js"
import installMigrationAgent from "./src/migration-agent.js"
import installRepairPolicy from "./src/repair-policy.js"
import installRepair from "./src/repair.js"
import installTranslationStages from "./src/translation-stages.js"
import installTranslation from "./src/translation.js"
import installRevisions from "./src/revisions.js"
import installDeletion from "./src/deletion.js"
import installTasks from "./src/tasks.js"
import installPlans from "./src/plans.js"
import installTemplates from "./src/templates.js"
import installTemplateUi from "./src/template-ui.js"
import installDocumentWork from "./src/document-work.js"
import installDocuments from "./src/documents.js"
import installPlanTools from "./src/plan-tools.js"
import installExport from "./src/export.js"
import installTaskResults from "./src/task-results.js"
import installDelegation from "./src/delegation.js"
import installTaskHub from "./src/task-hub.js"
import installHostApproval from "./src/host-approval.js"
import installHostCommand from "./src/host-command.js"
import installTaskDock from "./src/task-dock.js"
import installStudyUi from "./src/study-ui.js"
import installLab from "./src/lab.js"
import installFocus from "./src/focus.js"
import installMemory from "./src/memory.js"
import installEvidence from "./src/evidence.js"
import installResearchNotes from "./src/research-notes.js"
import installBatches from "./src/batches.js"
import installWatch from "./src/watch.js"
import installController from "./src/controller.js"
import installHost from "./src/host.js"

export function compose(instance) {
  Object.assign(instance, {core, conversations:new core.Conversations()}, workers)
  installIcons(instance)
  installControls(instance)
  installPapers(instance)
  installStore(instance)
  installUsage(instance)
  installColumns(instance)
  installCredentials(instance)
  installConfig(instance)
  installRuntime(instance)
  installFiles(instance)
  installContext(instance)
  installMcp(instance)
  installBridge(instance)
  installNoteReceipts(instance)
  installChanges(instance)
  installAgents(instance)
  installResearch(instance)
  installManaged(instance)
  installEvents(instance)
  installModels(instance)
  installUi(instance)
  installSettings(instance)
  installLibrary(instance)
  installArxiv(instance)
  installCatalog(instance)
  installAnchors(instance)
  installStudy(instance)
  installTranslator(instance)
  installPdfSource(instance)
  installGuidance(instance)
  installAgentTurn(instance)
  installProject(instance)
  installTranslationAgent(instance)
  installChoiceCards(instance)
  installArxivCard(instance)
  installMarginAgent(instance)
  installMigrationFiles(instance)
  installAlignment(instance)
  installMigrationTools(instance)
  installMigrationMarks(instance)
  installMigrationNotes(instance)
  installMigrationAgent(instance)
  installRepairPolicy(instance)
  installRepair(instance)
  installTranslationStages(instance)
  installTranslation(instance)
  installRevisions(instance)
  installDeletion(instance)
  installTasks(instance)
  installPlans(instance)
  installTemplates(instance)
  installTemplateUi(instance)
  installDocuments(instance)
  installDocumentWork(instance)
  installPlanTools(instance)
  installExport(instance)
  installTaskResults(instance)
  installDelegation(instance)
  installTaskHub(instance)
  installHostApproval(instance)
  installHostCommand(instance)
  installTaskDock(instance)
  installStudyUi(instance)
  installLab(instance)
  installFocus(instance)
  installMemory(instance)
  installEvidence(instance)
  installResearchNotes(instance)
  installBatches(instance)
  installWatch(instance)
  installController(instance)
  installHost(instance)
  return instance
}
