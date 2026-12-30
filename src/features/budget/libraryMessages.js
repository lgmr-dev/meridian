const en = {
  expandAll: "Expand all",
  collapseAll: "Collapse all",
  manageLibrary: "Manage custom library",
  backToYear: "Back to {year}",
  back: "Back",
  manageHelp:
    "Shared custom definitions across all years. Deleting a used definition requires reviewing every affected year. Add buttons let you reuse a definition in another year.",
  title: "Categories",
  help: "One reusable category library; an independent table for each year. Adding, moving, renaming or removing a row affects only its year. Topics do not set your layout.",
  otherCategories: "Other categories",
  categoryDetails: "Details for {name}",
  showInTable: "Show in table",
  locationNumber: "Location {number}",
  hiddenInYear: "Hidden in {year}",
  rowLevel: "Row level",
  rowLevelHelp:
    "Groups contain categories; categories contain items. Choose where this purpose belongs in your table.",
  layouts: "Layout groups",
  layoutsHelp: "Optional planning groups. Use them or build your own layout.",
  details: "Custom & details",
  detailsHelp:
    "Your custom names and imported details. Each stays independent, even when names match.",
  incomeTopics: "Income",
  expenseTopics: "Expenses",
  housing: "Housing",
  legacy: "Previously hidden",
  legacyHelp:
    "These older hidden rows still contribute to totals. Show them explicitly to review their entries.",
  showExisting: "Show existing",
  showExistingNamed: "Show existing {name}",
  hiddenCount: "Hidden rows in {year}: {count}",
  uses: "Rows in {year}: {count}",
  deleteRow: "Delete {name}",
  deleteConfirm: "Delete this row and all its entries?",
  deleteGroupConfirm: "Delete this group, its rows and all entries?",
  deleteCategoryConfirm: "Delete this category, its items and all entries?",
  deleteImpact: "Rows: {rows}. Entries: {entries}. Year: {year}. Totals may change.",
  deleteSelected: "Remove {name} from {year}?",
  deleteLibrary: "Delete {name} from the library?",
  deleteLibraryNamed: "Delete {name} from library",
  deleteLibraryUsed:
    "Rows to delete: {rows}. Recorded entries: {entries}. Years: {yearList}. Totals may change.",
  deleteLibraryUnused:
    "This custom category has no table rows. It will be removed from the shared library.",
  deleteFinal:
    "Delete this custom category and every affected row and entry? This cannot be undone after saving.",
  confirmDelete: "Delete",
  confirmLibraryDelete: "Delete from library",
  deleteDone: "Row and entries deleted. Save to apply.",
  deleted: "Category and its rows deleted. Save to apply.",
  search: "Search library",
  searchHelp: "Search translated names and category aliases. Custom names stay as entered.",
  preferencesUnavailable:
    "Sidebar preferences could not be restored or saved on this device. Retry to remember your current choices.",
  retryPreferences: "Retry saving preferences",
  tablePreferencesUnavailable:
    "Table expansion preferences could not be restored or saved on this device. Retry to remember your current choices.",
  groups: "Groups",
  categories: "Categories",
  items: "Items",
  group: "Group",
  category: "Category",
  item: "Item",
  builtIn: "Default",
  custom: "Custom",
  archived: "Archived",
  showArchived: "Show archived definitions",
  archive: "Archive",
  restore: "Restore",
  archiveNamed: "Archive {name}",
  restoreNamed: "Restore {name}",
  empty: "No categories found. Use an Add button below the table to create your own.",
  noYear: "Select or create a year to choose its rows.",
  selection: "{visible} of {total} rows shown in {year}",
  notSelected: "Not selected in {year}",
  selectHelp:
    "Checked means that {year} has a row for this category. Check to choose where to add a row. Uncheck to delete its rows and entries from {year}, after a confirmation.",
  selectedHelp:
    "Defaults and custom rows used in {year}. Unchecking asks you to delete their rows and entries from this year.",
  archiveQuestion: "Archive {name} from the shared library?",
  archiveUsed:
    "This also hides {rows} rows across {years} years ({yearList}). Recorded amounts, history and totals are preserved. You can restore this definition later.",
  archiveUnused:
    "This definition has no table rows. It will leave the available list and can be restored later.",
  archiveFinal:
    "Confirm that all affected rows should be hidden. No financial records will be deleted.",
  continue: "Review affected rows",
  confirmArchive: "Confirm archive",
  cancel: "Cancel",
  stale:
    "The year or library usage changed. This action was canceled; review the current rows and try again.",
  failed:
    "The library changed or this destination is no longer available. Review your selection and try again.",
  addGroup: "Add group",
  addCategory: "Add category",
  addItem: "Add item",
  addHelp: "Reuse a category or create your own. Each addition is an independent row.",
  existing: "Use existing",
  create: "Create custom",
  definition: "Category",
  chooseDefinition: "Choose a category",
  newName: "Custom name",
  nameHelp:
    "Use a clear name, up to 200 characters. Custom names are not automatically translated.",
  invalidName: "Enter a name between 1 and 200 characters.",
  destination: "Add to",
  destinationHelp:
    "Choose the parent for this new row. Only available parents with a compatible income or expense type are listed.",
  chooseDestination: "Choose a destination",
  noDestination:
    "No compatible destination is available. Add or show a parent group or category first.",
  noDefinitions: "No categories found. Clear your search or choose Create custom.",
  type: "Financial type",
  typeHelp:
    "Income adds to income totals. Expenses and discretionary spending both add to expense totals; discretionary spending can be reduced when needed.",
  income: "Income",
  expense: "Expenses",
  discretionary: "Discretionary expenses",
  add: "Add",
  added: "Row added. You can reuse this category again.",
  restored: "Definition restored. Previously selected rows are available again.",
  archiveDone: "Definition archived. Amounts, history and totals are preserved.",
  hideRow: "Hide {name}",
  hideConfirm: "Hide row? Amounts stay in totals.",
  totalsNotice:
    "Previously hidden rows remain included in totals. Use Show existing in Categories to review them.",
};

const ptBR = {
  expandAll: "Expandir tudo",
  collapseAll: "Recolher tudo",
  manageLibrary: "Gerenciar biblioteca personalizada",
  backToYear: "Voltar para {year}",
  back: "Voltar",
  manageHelp:
    "Definições personalizadas compartilhadas entre todos os anos. Excluir uma definição em uso exige revisar cada ano afetado. Os botões de adicionar permitem reutilizar uma definição em outro ano.",
  title: "Categorias",
  help: "Uma biblioteca de categorias reutilizáveis; uma tabela independente para cada ano. Adicionar, mover, renomear ou remover uma linha afeta apenas seu ano. Os temas não definem a estrutura.",
  otherCategories: "Outras categorias",
  categoryDetails: "Detalhes de {name}",
  showInTable: "Exibir na tabela",
  locationNumber: "Local {number}",
  hiddenInYear: "Oculto em {year}",
  rowLevel: "Nível da linha",
  rowLevelHelp:
    "Grupos contêm categorias; categorias contêm itens. Escolha onde este conceito se encaixa na tabela.",
  layouts: "Grupos de planejamento",
  layoutsHelp: "Grupos de planejamento opcionais. Use-os ou monte sua própria estrutura.",
  details: "Personalizados e detalhes",
  detailsHelp:
    "Seus nomes personalizados e detalhes importados. Cada um permanece independente, mesmo com nomes iguais.",
  incomeTopics: "Receitas",
  expenseTopics: "Despesas",
  housing: "Moradia",
  legacy: "Ocultos anteriormente",
  legacyHelp:
    "Estas linhas ocultas antigas continuam compondo os totais. Exiba-as explicitamente para revisar os lançamentos.",
  showExisting: "Exibir existentes",
  showExistingNamed: "Exibir existentes de {name}",
  hiddenCount: "Linhas ocultas em {year}: {count}",
  uses: "Linhas em {year}: {count}",
  deleteRow: "Excluir {name}",
  deleteConfirm: "Excluir esta linha e todos os seus lançamentos?",
  deleteGroupConfirm: "Excluir este grupo, suas linhas e todos os lançamentos?",
  deleteCategoryConfirm: "Excluir esta categoria, seus itens e todos os lançamentos?",
  deleteImpact: "Linhas: {rows}. Lançamentos: {entries}. Ano: {year}. Os totais podem mudar.",
  deleteSelected: "Remover {name} de {year}?",
  deleteLibrary: "Excluir {name} da biblioteca?",
  deleteLibraryNamed: "Excluir {name} da biblioteca",
  deleteLibraryUsed:
    "Linhas a excluir: {rows}. Lançamentos registrados: {entries}. Anos: {yearList}. Os totais podem mudar.",
  deleteLibraryUnused:
    "Esta categoria personalizada não possui linhas na tabela. Ela será removida da biblioteca compartilhada.",
  deleteFinal:
    "Excluir esta categoria personalizada e todas as linhas e lançamentos afetados? Após salvar, não é possível desfazer.",
  confirmDelete: "Excluir",
  confirmLibraryDelete: "Excluir da biblioteca",
  deleteDone: "Linha e lançamentos excluídos. Salve para aplicar.",
  deleted: "Categoria e suas linhas excluídas. Salve para aplicar.",
  search: "Buscar na biblioteca",
  searchHelp:
    "Busque nomes traduzidos e termos das categorias. Nomes personalizados permanecem como foram escritos.",
  preferencesUnavailable:
    "Não foi possível restaurar ou salvar as preferências da barra lateral neste dispositivo. Tente novamente para guardar suas escolhas atuais.",
  retryPreferences: "Tentar salvar preferências novamente",
  tablePreferencesUnavailable:
    "Não foi possível restaurar ou salvar as preferências de expansão da tabela neste dispositivo. Tente novamente para guardar suas escolhas atuais.",
  groups: "Grupos",
  categories: "Categorias",
  items: "Itens",
  group: "Grupo",
  category: "Categoria",
  item: "Item",
  builtIn: "Padrão",
  custom: "Personalizado",
  archived: "Arquivado",
  showArchived: "Mostrar definições arquivadas",
  archive: "Arquivar",
  restore: "Restaurar",
  archiveNamed: "Arquivar {name}",
  restoreNamed: "Restaurar {name}",
  empty: "Nenhuma categoria encontrada. Use um botão de adição abaixo da tabela para criar a sua.",
  noYear: "Selecione ou crie um ano para escolher suas linhas.",
  selection: "{visible} de {total} linhas exibidas em {year}",
  notSelected: "Não selecionado em {year}",
  selectHelp:
    "Marcado significa que {year} tem uma linha para esta categoria. Marque para escolher onde adicionar uma linha. Desmarque para excluir as linhas e os lançamentos dela em {year}, após uma confirmação.",
  selectedHelp:
    "Categorias padrão e linhas personalizadas usadas em {year}. Desmarcar solicita a exclusão de suas linhas e lançamentos deste ano.",
  archiveQuestion: "Arquivar {name} na biblioteca compartilhada?",
  archiveUsed:
    "Isso também oculta {rows} linhas em {years} anos ({yearList}). Valores registrados, histórico e totais são preservados. A definição pode ser restaurada depois.",
  archiveUnused:
    "Esta definição não possui linhas na tabela. Ela sairá da lista disponível e poderá ser restaurada depois.",
  archiveFinal:
    "Confirme que todas as linhas afetadas devem ser ocultadas. Nenhum registro financeiro será excluído.",
  continue: "Revisar linhas afetadas",
  confirmArchive: "Confirmar arquivamento",
  cancel: "Cancelar",
  stale:
    "O ano ou o uso da biblioteca mudou. Esta ação foi cancelada; revise as linhas atuais e tente novamente.",
  failed:
    "A biblioteca mudou ou este destino não está mais disponível. Revise sua seleção e tente novamente.",
  addGroup: "Adicionar grupo",
  addCategory: "Adicionar categoria",
  addItem: "Adicionar item",
  addHelp: "Reutilize uma categoria ou crie a sua. Cada adição cria uma linha independente.",
  existing: "Usar existente",
  create: "Criar personalizado",
  definition: "Categoria",
  chooseDefinition: "Escolha uma categoria",
  newName: "Nome personalizado",
  nameHelp:
    "Use um nome claro, com até 200 caracteres. Nomes personalizados não são traduzidos automaticamente.",
  invalidName: "Informe um nome entre 1 e 200 caracteres.",
  destination: "Adicionar em",
  destinationHelp:
    "Escolha o grupo ou a categoria para esta linha. Apenas destinos disponíveis com tipo compatível de receita ou despesa são listados.",
  chooseDestination: "Escolha um destino",
  noDestination:
    "Nenhum destino compatível disponível. Adicione ou exiba primeiro um grupo ou uma categoria.",
  noDefinitions: "Nenhuma categoria encontrada. Limpe a busca ou escolha Criar personalizado.",
  type: "Tipo financeiro",
  typeHelp:
    "Receitas compõem o total de receitas. Despesas e despesas discricionárias compõem o total de despesas; as discricionárias podem ser reduzidas quando necessário.",
  income: "Receitas",
  expense: "Despesas",
  discretionary: "Despesas discricionárias",
  add: "Adicionar",
  added: "Linha adicionada. Você pode reutilizar esta categoria novamente.",
  restored:
    "Definição restaurada. As linhas selecionadas anteriormente estão disponíveis novamente.",
  archiveDone: "Definição arquivada. Valores, histórico e totais foram preservados.",
  hideRow: "Ocultar {name}",
  hideConfirm: "Ocultar linha? Os valores continuam nos totais.",
  totalsNotice:
    "Linhas ocultas anteriormente continuam compondo os totais. Use Exibir existentes em Categorias para revisá-las.",
};

export const budgetLibraryMessages = (lang) => (lang === "pt-BR" ? ptBR : en);

export function libraryText(template, values) {
  return template.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);
}
