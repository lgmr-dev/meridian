const messages = {
  en: {
    title: "Budget",
    loading: "Loading saved Budget…",
    retry: "Retry",
    create: "Create Budget",
    createHelp: "Start a Budget, then choose its years and categories.",
    upgrade: "Upgrade saved Budget",
    upgradeHelp:
      "Bring your saved Budget into the category library. Your recorded amounts and original file are preserved.",
    unavailable:
      "Saved Budget is unavailable or its identity could not be verified. Retry loading it. No replacement or empty budget will be created.",
    failed: "Budget could not be loaded. Saved data was not replaced. Retry.",
    updateRequired: "This backend is an older version. Update Meridian before opening Budget.",
    recoveryBlocked:
      "Older Budget changes could not be preserved safely. Free browser storage or resolve the saved queue, then retry. No changes were discarded.",
    unsavedRecovery:
      "Your unsaved Budget is still held in this window. Download it before reloading Meridian, then import it into the same Budget after reconnecting. Nothing is saved by downloading.",
    downloadUnsaved: "Download unsaved Budget",
    namespaceUnavailable:
      "Access to this data directory could not be verified. Editing is stopped. Recover any unsaved Budget before reloading Meridian.",
    unsavedDownloadFailed:
      "The download failed. Your unsaved Budget is still held here. Retry before closing or reloading this window.",
    yearUnavailable: "{requested} is not available in this budget. Showing {shown}.",
  },
  "pt-BR": {
    title: "Orçamento",
    loading: "Carregando orçamento salvo…",
    retry: "Tentar novamente",
    create: "Criar orçamento",
    createHelp: "Crie um orçamento e escolha seus anos e categorias.",
    upgrade: "Atualizar orçamento salvo",
    upgradeHelp:
      "Passe seu orçamento salvo para a biblioteca de categorias. Os valores registrados e o arquivo original serão preservados.",
    unavailable:
      "O orçamento salvo está indisponível ou sua identidade não pôde ser verificada. Tente carregá-lo novamente. Nenhum orçamento vazio ou substituto será criado.",
    failed:
      "Não foi possível carregar o orçamento. Os dados salvos não foram substituídos. Tente novamente.",
    updateRequired:
      "O servidor está em uma versão antiga. Atualize o Meridian antes de abrir o orçamento.",
    recoveryBlocked:
      "Não foi possível preservar com segurança as alterações do orçamento antigo. Libere espaço no navegador ou resolva a fila de salvamento e tente novamente. Nenhuma alteração foi descartada.",
    unsavedRecovery:
      "Seu orçamento não salvo continua nesta janela. Baixe-o antes de recarregar o Meridian e importe-o no mesmo orçamento após reconectar. O download não salva alterações no aplicativo.",
    downloadUnsaved: "Baixar orçamento não salvo",
    namespaceUnavailable:
      "Não foi possível verificar o acesso a esta pasta de dados. A edição foi interrompida. Recupere o orçamento não salvo antes de recarregar o Meridian.",
    unsavedDownloadFailed:
      "O download falhou. Seu orçamento não salvo continua aqui. Tente novamente antes de fechar ou recarregar esta janela.",
    yearUnavailable: "{requested} não está disponível neste orçamento. Exibindo {shown}.",
  },
};

export function budgetDatasetMessages(lang) {
  return messages[lang] || messages.en;
}
