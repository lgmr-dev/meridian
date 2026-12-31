import { ptBR as budgetOverviewMessages } from "./budgetOverviewMessages";

export const PT_BR = {
  topTabs: {
    retirement: "APOSENTADORIA",
    portfolio: "ESTRATÉGIA",
    stockSelection: "SELEÇÃO DE AÇÕES",
    netWorth: "PATRIMÔNIO",
    budget: "ORÇAMENTO",
    tax: "IMPOSTOS",
  },

  allocation: {
    settings: {
      currencyInvalid: "Moeda desconhecida",
      currencyUnavailable:
        "A validação da moeda está temporariamente indisponível. Tente novamente.",
    },
  },

  common: {
    save: "Salvar",
    reset: "Redefinir",
    information: "Informações",
    mainNavigation: "Navegação principal",
    fxRatesFailed: "Falha ao buscar taxas para: {currencies}",
    fxRateFetchFailed: "Falha ao buscar a taxa de câmbio",
    responseInvalidJson: "{label} retornou JSON inválido.",
    requestHttpFailed: "{label} falhou com HTTP {status}.",
    invalidResponse: "{label} retornou um resultado inválido.",
    loading: "Carregando...",
    rerun: "REEXECUTAR",
    running: "EXECUTANDO\u2026",
    cancel: "CANCELAR",
    close: "FECHAR",
    forceRefresh: "FORÇAR ATUALIZAÇÃO",
    instructions: "Instruções",
    data: "Dados",
    purge: "Limpar",
    purgeTooltip: "Descartar o resultado em cache e voltar ao estado vazio.",
    denomination: "Denominação",
    ucitsMode: "Modo Investidor em EUR",
    eurInvestorShort: "EUR",
    ucitsBannerText: "O modo EUR usa a janela histórica alinhada ao HICP a partir de 1996.",
    ucitsTooltip:
      "Ative EUR para modelar o retorno não protegido em EUR dos instrumentos selecionados listados em USD. Os retornos usam câmbio histórico e os valores reais usam o HICP da zona do euro. É uma transformação de denominação, não uma verificação de elegibilidade UCITS nem uma substituição de fundos.",
    strategyResultStale: "Configuração alterada. Execute novamente.",
    strategyResultUnverifiable:
      "O Meridian não consegue verificar o plug-in de dados de mercado deste resultado. O resultado pode estar desatualizado.",
    dataWindowLabel: "Janela de dados",
    dataWindowInfo:
      "As simulações usam apenas meses completos, então o mês atual nunca é incluído. Um mês fica disponível depois que termina e seus dados de origem são publicados. Execute novamente então para incluí-lo.",
    dataWindowOutdatedLabel: "Desatualizado",
    dataWindowOutdated:
      "Calculado em {ranOn}. Meses completos mais recentes podem estar disponíveis. Execute novamente para atualizar.",
    dataWindowEstimatedCpi:
      "A inflação de {months} é uma estimativa, porque o órgão de estatísticas dos EUA não publicou o CPI desse mês.",
    dataWindowOutdatedUnknownRun:
      "Meses completos mais recentes podem estar disponíveis. Execute novamente para atualizar.",
    strategyInvalidInputs: "Corrija as entradas inválidas da Estratégia antes de executar.",
    strategyResultCacheSizeWarning:
      "O cache do resultado da Estratégia foi ignorado ou limpo porque o resultado excedeu o limite seguro de armazenamento do navegador. O resultado atual em memória permanece disponível até recarregar.",
    strategyResultCacheStorageWarning:
      "O armazenamento do navegador não pôde guardar este resultado da Estratégia. O resultado atual em memória permanece disponível até recarregar.",
    exploreResultCacheIncompleteWarning:
      "O último salvamento do Explore não terminou. Execute a clusterização novamente.",
    exploreResultCacheUnreadableWarning:
      "Não foi possível carregar o resultado salvo do Explore. Execute a clusterização novamente.",
    exploreResultCacheInvalidWarning:
      "O resultado salvo do Explore é inválido. Execute a clusterização novamente.",
    strategyResultCacheInvalidWarning:
      "Um resultado salvo da Estratégia era inválido e foi limpo. Execute o fluxo novamente para reconstruí-lo.",
    strategyTabStoppedSafely: "A aba Estratégia foi interrompida com segurança",
    strategyTabRecoveryMessage:
      "Um resultado salvo ou recém-retornado não pôde ser exibido com segurança. Limpe apenas os resultados salvos da Estratégia e tente novamente.",
    strategyTabStorageRecoveryFailed:
      "Os resultados salvos da Estratégia não puderam ser limpos. Verifique o acesso ao armazenamento do navegador e tente novamente.",
    strategyTabClearAndRetry: "Limpar resultados salvos e tentar novamente",
    numericRange: "O valor deve estar entre {min} e {max}.",
    numericRangeExclusiveMin: "O valor deve ser maior que {min} e no máximo {max}.",
    numericRangeExclusiveMax: "O valor deve ser no mínimo {min} e menor que {max}.",
    numericRangeExclusive: "O valor deve ser maior que {min} e menor que {max}.",
    numericInvalid: "Insira um número válido.",
    weightsPositive:
      "Os pesos devem ser finitos, maiores que 0% e no máximo 1000% para tickers preenchidos.",
    weightsNonNegative: "Os pesos devem ser finitos e ficar entre 0% e 1000%.",
    grossExposureRange: "A exposição bruta deve ficar entre 100% e {max}%.",
    grossExposureStatus: "Exposição bruta {pct}%",
    error: "Erro",
    technicalDetails: "Detalhes técnicos",
    downloadingTicker: "Baixando {ticker} ({current}/{total})",
    loadingTickerProgress: "Baixando {ticker} ({current}/{total})",
    monteCarloProgress: "Simulação ({current}/{total})",
    runDigest: "EXECUÇÃO {digest}",
    sidebar: {
      openSettings: "Abrir barra lateral de configurações",
      closeSettings: "Fechar barra lateral de configurações",
      settingsRegion: "Barra lateral de configurações",
      expand: "Expandir barra lateral",
      collapse: "Recolher barra lateral",
      resize: "Redimensionar barra lateral",
    },
    modeLabels: {
      backtest: "Teste retroativo",
      optimize: "Otimização",
      explore: "Explorar",
      valuation: "Avaliação",
      quality: "Qualidade",
      scrape: "Coletar",
      compute: "Calcular",
      simulation: "Gráfico",
      compare: "Comparar",
      chart: "Gráfico",
    },
    viewSelector: "Visualização do resultado",
    addTicker: "+ ADICIONAR TICKER",
    addGroup: "+ ADICIONAR GRUPO",
    remove: "Remover",
    select: "selecionar",
    ticker: "TICKER",
    tickerInfo:
      "O símbolo do ticker do ativo, por exemplo SPY. O provedor de dados ativo verifica o símbolo. Uma marca de seleção indica um símbolo válido.",
    wt: "PESO%",
    weightInfo:
      "A parcela do valor do portfólio para este ticker, em porcentagem. O indicador acima das linhas mostra a soma dos pesos absolutos.",
    weightRowInfo:
      "O ticker e o peso desta linha. O provedor de dados verifica o ticker. O peso é a parcela do valor do portfólio, em porcentagem.",
    currency: "Moeda",
    min: "MÍN",
    max: "MÁX",
    group: "GRUPO",
    name: "NOME",
    budget: "ORÇAMENTO",
    sims: "simulações",
    cached: "em cache",
    symbols: "símbolos",
    tickers: "tickers",
    received: "recebidos",
    converged: "convergiu",
    year: "ano",
    yearShort: "A",
    perAnnum: "a.a.",
    years: "anos",
    monthAbbrev: "mês",
    month: "mês",
    months: "meses",
    history: "histórico",
    retire: "aposentadoria",
    retireLabel: "APOSENTADORIA",
    leveraged: "ALAVANCADO",
    ofInitial: "do inicial",
    noGlide: "sem transição (troca instantânea)",
    glideYears: "anos de transição",
    swr: "TSR",
    moReal: "/mês real",
    paths: "caminhos",
    inflationAdj: "ajust. inflação",
    annualised: "anualizado",
    pessimistic: "pessimista",
    optimistic: "otimista",
    bootstrapMean: "média bootstrap",
    meanWeights: "pesos médios",
    auto: "Auto",
    none: "Nenhum",
    metric: "Métrica",
    portfolio: "Portfólio",
    searchTicker: "Buscar ticker ou nome...",
    searchTickers: "Buscar tickers...",
    noResults: "Nenhum resultado corresponde aos filtros atuais.",
    tickerNotFound: 'Ticker "{ticker}" não encontrado',
    weightTickerInput: "{context} — ticker {index}",
    removeWeightTicker: "{context} — remover {ticker}",
    mustEqual100: "deve somar 100%",
    weightsMustSum: "os pesos devem somar 100% cada",
    assetWeight: "peso de {ticker}",
    assetMinimumWeight: "Peso mínimo de {ticker}",
    assetMaximumWeight: "Peso máximo de {ticker}",
    groupBudgetWeight: "Orçamento do grupo {group}",
    budgetAutoHint:
      "Orçamento > 0 é um alvo exato do grupo para qualquer objetivo. Orçamento = 0 aloca automaticamente a exposição restante.",
    returnTiltHint:
      "Estimativas de retorno usam bootstrap com encolhimento de Bayes-Stein. Se os cenários conjuntos factíveis variarem materialmente, reduza κ.",
    hitZeroRetirement: "chegou a {zero} na aposentadoria",
    runningSimulations: "EXECUTANDO {n} SIMULAÇÕES...",
    yrTimesNPaths: "{yr} anos × {n} caminhos",
    runningBacktest: "Executando teste retroativo",
    optimizingPortfolio: "OTIMIZANDO PORTFÓLIO...",
    bootstrapHint: "Otimização bootstrap + teste retroativo histórico",
    screeningQuality: "AVALIANDO FATORES DE QUALIDADE...",
    screening: "FILTRANDO...",
    runningValuation: "EXECUTANDO AVALIAÇÃO...",
    resolvingSources: "Resolvendo fontes...",
    screeningNSymbols: "Filtrando {n} símbolos...",
    processingProgress: "Processando {current}/{total}: {ticker}",
    fetchingSP500: "Buscando tickers do S&P 500...",
    fetchingNasdaq100: "Buscando tickers do NASDAQ 100...",
    fetchingFII: "Buscando tickers de FIIs...",
    selectSourcesFirst:
      "Selecione fontes ou adicione tickers à sua lista de acompanhamento primeiro",
    addTickerFirst: "Adicione pelo menos um ticker à lista de acompanhamento",
    weightsError: "Os pesos do portfólio devem somar 100% (início: {start}%, fim: {end}%)",
  },

  strategyCharts: {
    samplePaths: "Caminhos amostrais",
    p5_95: "percentis 5–95",
    p10_90: "percentis 10–90",
    p25_75: "percentis 25–75",
    p90: "percentil 90",
    p10: "percentil 10",
    median: "Mediana",
    cumulativeContributions: "Aportes reais acumulados",
    progressionTitle: "PROGRESSÃO MONTE CARLO (REAL)",
    progressionNote:
      "Os marcos usam o poder de compra do mês zero. O horizonte final sempre é incluído, mesmo quando não é um marco padrão.",
  },

  retirement: {
    title: "PLANEJADOR DE APOSENTADORIA",
    futureSchemaIncompatible:
      "Este plano de Aposentadoria foi criado por uma versão mais recente do Meridian e não pode ser alterado nem executado com segurança. Atualize o Meridian antes de continuar.",
    invalidConfigAtPath: "Configuração de Aposentadoria inválida em {path} ({code}).",
    resetInvalidConfig: "REDEFINIR CONFIGURAÇÕES DE APOSENTADORIA",
    runSimulation: "EXECUTAR SIMULAÇÃO",
    weightsInvalidReason: "Os pesos da trajetória devem somar 100% (início {start}%, fim {end}%).",
    invalidInputsReason: "Corrija as entradas inválidas de Aposentadoria antes de executar.",
    resultStale:
      "As configurações de aposentadoria mudaram. O resultado mantido ainda usa as premissas originais.",
    realEstateResultStale:
      "As configurações imobiliárias mudaram. O resultado mantido ainda usa as premissas originais.",
    resultCacheSizeWarning:
      "Este resultado de Aposentadoria é grande demais para o cache seguro do navegador. Ele permanece disponível até recarregar.",
    resultCacheStorageWarning:
      "O navegador não conseguiu guardar este resultado de Aposentadoria. Ele permanece disponível até recarregar.",
    resultCacheWarning:
      "Este resultado de Aposentadoria não pôde ser guardado. Ele permanece disponível até recarregar.",
    invalidResult:
      "A simulação retornou um resultado incompatível ou malformado. Nenhum resultado foi aceito.",
    responseIdentityMismatch:
      "A resposta não corresponde à solicitação ativa de Aposentadoria. O resultado anterior foi mantido.",
    scenarios: {
      save: "Salvar",
      saving: "Salvando…",
      saved: "Salvo",
      saveFailed: "Não foi possível salvar o cenário",
      listFailed:
        "Não foi possível carregar os cenários salvos. Verifique o serviço local e tente novamente",
      loadFailed: "Não foi possível carregar o cenário",
      renameFailed: "Não foi possível renomear o cenário",
      invalidRenameResponse: "Resposta inválida ao renomear o cenário",
      conflictingDenomination: "Denominação conflitante no cenário",
      invalidDenomination: "Denominação inválida no cenário",
      missingDenomination: "Denominação ausente no cenário",
      deleteFailed: "Não foi possível excluir o cenário",
      compareFailed: "Não foi possível comparar os cenários selecionados",
      mixedDenomination:
        "Selecione cenários em uma única denominação. Resultados em USD e EUR não podem compartilhar uma comparação sem uma base cambial explícita.",
      missingConfig: "O cenário salvo não tem configuração",
      noResult: "A simulação não retornou resultado para comparação",
      empty:
        "Nenhum cenário salvo. Execute uma simulação no modo Gráfico e escolha Salvar para começar a comparar.",
      select: "Selecionar cenário",
      load: "Carregar",
      rename: "Renomear",
      delete: "Excluir",
      comparison: {
        savedScenarios: "CENÁRIOS SALVOS",
        selectScenarios: "SELECIONAR CENÁRIOS",
        selectedCount: "{count} selecionados",
        instruction: "Selecione de 2 a 4 cenários e compare.",
        instructionInfo:
          "Selecione cenários salvos na mesma moeda. Cada comparação executa de novo as configurações salvas com no máximo 1.000 caminhos. Planos sem semente própria compartilham uma semente para reduzir o ruído amostral.",
        median: "Mediana",
        ruin: "Ruína",
        summaryInfo:
          "Mediana é o valor mediano (P50) da carteira no fim da execução salva, na moeda do cenário. Ruína é a parcela dos caminhos simulados em que o dinheiro acabou.",
        loading: "CARREGANDO…",
        compareCount: "COMPARAR {count} CENÁRIOS",
        failureOne: "Não foi possível simular 1 cenário:",
        failureMany: "Não foi possível simular {count} cenários:",
        chartTitle: "COMPARAÇÃO DO VALOR DO PORTFÓLIO (MEDIANA, REAL)",
        keyMetrics: "MÉTRICAS PRINCIPAIS",
        metric: "Métrica",
        year: "Ano {year}",
        yearTick: "A{year}",
        configDetails: "DETALHES DA CONFIGURAÇÃO",
        configDetailsInfo:
          "Todos os campos de configuração da barra lateral, o limite da comparação e a contagem autenticada de simulações executadas. Ative Apenas diferenças para ocultar as linhas idênticas em todos os cenários selecionados.",
        allIdentical: "Todos os campos de configuração são idênticos nos cenários selecionados.",
        field: "Campo",
        differencesOnly: "Apenas diferenças",
        differencesOnlyTitle: "Ocultar linhas de configuração idênticas em todos os cenários",
        loaded: '"{name}" carregado',
        deleteConfirm: "Excluir?",
        replaceConfirm: "Substituir a configuração atual?",
        yes: "Sim",
        no: "Não",
        loadTitle: "Carregar este cenário na simulação",
        phaseName: "Fase {index}",
        phaseAllocation: "Alocação",
        phaseAllocationInherited: "Herdar trajetória",
        yearShort: "a",
        monthShort: "mês",
        perMonth: "/mês",
        perYear: "/ano",
        guardrailInitial: "inicial",
        guardrailAdjustment: "ajuste",
        guardrailNoCut: "sem corte",
        methodFixedReal: "Real fixo",
        methodPortfolioPct: "% do portfólio",
        methodGuytonKlinger: "Guyton-Klinger",
        sectionWealth: "Patrimônio e horizonte",
        sectionCashFlow: "Plano de fluxo de caixa",
        sectionWithdrawal: "Resgate",
        sectionGlide: "Trajetória do portfólio",
        sectionTax: "Impostos",
        sectionCosts: "Custos de negociação",
        sectionFire: "FIRE",
        initialWealth: "Patrimônio inicial",
        simulationYears: "Anos de simulação",
        displayWindow: "Janela de exibição",
        savedSimulations: "Contagem de simulações salva",
        comparisonSimulationCap: "Limite de simulações da comparação",
        executedSimulations: "Contagem de simulações executada",
        simulationSeed: "Semente da simulação",
        dataProvider: "Provedor de dados",
        blockBootstrap: "Reamostragem em blocos",
        mode: "Modo",
        multiPhase: "Múltiplas fases",
        twoPhase: "Duas fases",
        monthlySaving: "Poupança mensal",
        savingStart: "Início da poupança",
        retirementStart: "Início da aposentadoria",
        phases: "Fases",
        method: "Método",
        monthlyWithdrawal: "Resgate mensal",
        withdrawalRate: "Taxa de resgate",
        guardrails: "Barreiras GK",
        startPortfolio: "Portfólio inicial",
        endPortfolio: "Portfólio final",
        glideYears: "Anos de transição",
        capitalGainsRate: "Taxa sobre ganho de capital",
        dividendRate: "Taxa sobre dividendos",
        dividendYield: "Rendimento de dividendos estimado",
        gainFraction: "Fração de ganho no resgate",
        orderCostFlat: "Custo por ordem (fixo)",
        orderCostPct: "Custo por ordem (% do patrimônio)",
        monthlyExpenses: "Despesas mensais",
        fiMultiple: "Múltiplo FI",
        targetExpenseCoverage: "Meta de cobertura das despesas",
        incomeYieldMode: "Modo de rendimento da renda",
        comparisonYieldModes: "Comparações de rendimento no gráfico",
        customYield: "Rendimento personalizado",
        incomeAllocation: "Alocação para renda",
        customMilestones: "Marcos personalizados",
        ofPortfolio: "do portfólio",
        yieldPortfolio: "Portfólio",
        yieldFii: "FII",
        yieldReit: "REIT",
        yieldCustom: "Personalizado",
        metricMedianFinal: "Mediana final",
        metricRuinRate: "Taxa de ruína",
        metricP10Final: "P10 final",
        metricP90Final: "P90 final",
        metricPassiveNow: "Renda passiva (p50) — agora",
        metricFiNumber: "Número FI",
        metricFiRatioRetirement: "Razão FI — na aposentadoria",
        metricPassiveRetirement: "Renda passiva (p50) — na aposentadoria",
        metricCoverageRetirement: "Cobertura de despesas — na aposentadoria",
        metricMonthlyExpenses: "Despesas mensais",
        metricPhases: "Fases",
        phaseCount: "{count} fases",
        twoPhaseName: "2 fases",
        dateLocale: "pt-BR",
      },
    },
    modes: {
      simulation: "SIMULAÇÃO",
      realEstate: "IMÓVEIS",
    },
    sidebarTabs: {
      portfolio: "PORTFÓLIO",
      goals: "OBJETIVOS",
      tax: "IMPOSTOS",
      advanced: "AVANÇADO",
      fire: "FIRE",
    },
    portfolio: {
      title: "Portfólio",
      initialWealth: "Patrimônio Inicial",
    },
    startPortfolio: {
      title: "Portfólio Inicial (Pré-Aposentadoria)",
      weightsTitle: "Pesos",
    },
    endPortfolio: {
      title: "Portfólio Final (Pós-Aposentadoria)",
      weightsTitle: "Pesos",
      glideDuration: "Duração da Transição",
      glideSuffix: "anos antes da aposentadoria",
    },
    simulationWindow: {
      title: "Janela de Simulação",
      totalSimulation: "Simulação Total",
      displayWindow: "Janela de Exibição",
    },
    savingsPhase: {
      title: "Fase de Acumulação",
      monthlyContribution: "Aporte Mensal (nominal)",
      savingsStart: "Início da Acumulação",
      savingsStartSuffix: "anos a partir de agora",
    },
    retirementPhase: {
      title: "Fase de Aposentadoria",
      retirementStart: "Início da Aposentadoria",
      retirementStartSuffix: "anos a partir de agora",
      withdrawalMethod: "Método de Resgate",
      fixedMonthly: "Real fixo",
      pctPortfolio: "% do portfólio",
      guytonKlinger: "Guyton-Klinger",
      monthlyWithdrawal: "Despesas Mensais de Vida",
      monthlyWithdrawalSub: "Em valores de hoje \u00b7 ajustado pela inflação",
      annualWithdrawalRate: "Taxa de Resgate Anual",
      withdrawalRateSuffix: "% do portfólio/ano",
    },
    cashFlowPlan: {
      title: "Plano de Fluxo de Caixa",
      modeSelector: "Modo do plano de fluxo de caixa",
      modeTwoPhase: "Duas Fases",
      modeMultiPhase: "Multi-Fase",
      defaultSavingsName: "Poupança",
      defaultRetirementName: "Aposentadoria",
      twoPhaseSavingsLabel: "Poupando",
      twoPhaseRetirementLabel: "Aposentando",
      phasePlaceholder: "Fase sem nome",
      labelStartYear: "Ano de início",
      labelEndYear: "Ano final",
      labelEndYearOpen: "aberto",
      labelMonthlySaving: "Poupança mensal",
      labelMonthlySpending: "Gasto mensal",
      phaseAllocationMode: "Alocação da fase",
      phaseAllocationInherit: "Herdar trajetória",
      phaseAllocationOverride: "Sobrescrever nesta fase",
      phaseAllocationWeights: "Pesos da sobrescrita",
      addPhase: "Adicionar fase",
      removePhase: "Remover fase",
      reorderHint: "Arraste para reordenar",
      movePhaseUp: "Mover fase para cima",
      movePhaseDown: "Mover fase para baixo",
      phaseName: "Nome da fase",
      phaseLabel: "Fase {index}",
      invalidPhase: "Esta fase salva é inválida. Remova-a para reparar o plano.",
      tagSaving: "Poupando",
      tagSpending: "Gastando",
      tagBridge: "Ponte",
      warnOverlap:
        'Fase "{curr}" sobrepõe "{prev}" (começa ano {currStart}, anterior termina ano {prevEnd})',
      warnGap: 'Lacuna entre "{prev}" (termina ano {prevEnd}) e "{curr}" (começa ano {currStart})',
      info: {
        monthlyContribution: "Valor nominal fixo poupado todo mês. Não é ajustado pela inflação.",
        savingsStart: "Ano, a partir de agora, em que a poupança começa.",
        retirementStart: "Ano, a partir de agora, em que os resgates começam.",
        withdrawalMethod:
          "Real fixo mantém o gasto mensal constante após a inflação. % do portfólio resgata uma parcela do patrimônio por ano, como na regra dos 4% do FIRE. Guyton-Klinger ajusta o gasto dentro de barreiras (Guyton & Klinger 2006).",
        monthlyWithdrawal: "Gasto mensal em valores de hoje, ajustado pela inflação a cada mês.",
        withdrawalRate: "Taxa anual de resgate como percentual do portfólio.",
        phaseAllocation:
          "Herde a trajetória global ou mantenha uma alocação explícita durante toda esta fase.",
        phaseAllocationWeights:
          "Estes pesos substituem a trajetória global em todos os meses desta fase e devem somar 100%.",
      },
      guardrails: {
        initialRate: "Taxa inicial",
        upperGuard: "Barreira superior",
        lowerGuard: "Barreira inferior",
        adjustmentOnBreach: "Ajuste ao cruzar o limite",
        noCutWindow: "Janela sem cortes",
        percentPerYear: "% / ano",
        yearsSuffix: "anos",
        info: {
          initialRate:
            "Âncora da taxa anual inicial de resgate. Na aposentadoria, o resgate mensal é esta taxa vezes o portfólio dividido por 12.",
          upperGuard:
            "Quando a taxa atual de resgate supera a taxa inicial vezes um mais esta barreira, a âncora de gasto é reduzida. O padrão é 20% acima.",
          lowerGuard:
            "Quando a taxa atual de resgate fica abaixo da taxa inicial vezes um menos esta barreira, a âncora de gasto é aumentada. O padrão é 20% abaixo.",
          adjustment:
            "Ajuste simétrico da âncora de gasto após cruzar uma barreira. O padrão é 10% (Guyton & Klinger 2006). Valores maiores reagem com mais força; menores suavizam o gasto.",
          noCutWindow:
            "Número de anos finais da simulação em que cortes de gasto ficam desativados. O padrão conservador do Meridian para aposentadoria antecipada é 10 anos; o artigo original usou 15.",
        },
      },
    },
    tax: {
      presetsTitle: "Predefinições",
      de: "DE 26,375%",
      us: "EUA 15%",
      noTax: "Sem Imposto",
      ratesTitle: "Alíquotas",
      capitalGainsRate: "Alíquota sobre Ganho de Capital",
      dividendTaxRate: "Alíquota sobre Dividendos",
      assumptionsTitle: "Premissas",
      estDivYield: "Dividendos Estimados",
      divYieldSuffix: "% / ano",
      withdrawalGainFraction: "Fração de Ganho no Resgate",
    },
    advanced: {
      simulationTitle: "Simulação",
      nSimulations: "Nº de Simulações",
      seed: "Semente da simulação",
      blockBootstrapTitle: "Reamostragem em Blocos",
      blockMin: "Bloco Mín",
      blockMax: "Bloco Máx",
      tradingCostsTitle: "Custos de Negociação",
      annualRebalanceFee: "Taxa Anual de Rebalanceamento",
      spreadSlippage: "Diferença de compra e venda / deslizamento",
      flatYr: "fixo/ano",
      aumYr: "% do patrimônio/ano",
      milestonesTitle: "Marcos",
      milestonesAdd: "Adicionar marco",
      milestonesPlaceholder: "ex. 3000000",
      currentPortfolio: "Portfólio Atual",
      fiNumber: "Número FI",
      customMilestone: "Marco personalizado",
      milestoneInputLabel: "Valor do marco personalizado",
      milestoneAddLabel: "Adicionar marco personalizado",
      milestoneRemoveLabel: "Remover marco personalizado {amount}",
    },
    inflation: {
      usCpi: "CPI",
      euroAreaHicp: "HICP",
      realValuesBasis: "{index}",
    },
    stats: {
      medianFinal: "Mediana Final",
      ruinRate: "Taxa de Ruína",
      p10Final: "P10 Final",
      p90Final: "P90 Final",
      survivalRetire30: "Sem Ruína até Aposent.+30a",
      vulnerability: "Vulnerabilidade",
      vulnerabilitySub: "P(patrimônio real < entrada na apos.) em apos.+5a",
      vulnerabilitySubClipped: "Limitado a aposentadoria+{years} anos",
      vulnerabilityChart: "VULNERABILIDADE NO INÍCIO DA APOSENTADORIA",
      vulnerabilityBenchmark:
        "Referência de inflação ({inflationIndex}): cada caminho é comparado ao próprio poder de compra na entrada da aposentadoria. A linha mostra a chance de ficar abaixo dessa base de patrimônio real ao longo do tempo.",
      vulnerabilityChartDescription:
        "Probabilidade mensal de o patrimônio ajustado pelo {inflationIndex} ficar abaixo do poder de compra na entrada da aposentadoria do mesmo caminho simulado durante a janela de risco inicial.",
      yearsAfterRetirement: "{years} anos após a aposentadoria",
      belowInflationBenchmark: "{probability}% abaixo da referência ajustada pela inflação",
    },
    snapshot: {
      title: "PANORAMA DO PORTFÓLIO (real, ajustado pela inflação)",
      headers: ["Ano", "P5", "P10", "P25", "Mediana", "P75", "P90", "P95", "Sobrevivência"],
    },
    incomeSnapshot: {
      title: "PANORAMA DA RENDA PASSIVA (mensal, no rendimento selecionado)",
      headers: ["Ano", "Portfólio", "P10", "P25", "Mediana", "P75", "P90", "Cobertura"],
    },
    milestone: {
      title: "ANÁLISE DE MARCOS — Quando vou alcançar...?",
      equityTitle: "MARCOS DE VALOR DO PORTFÓLIO",
      equitySub: "Tempo para atingir o valor-alvo do portfólio nas simulações",
      withdrawalTitle: "MARCOS DE RESGATE SUSTENTÁVEL",
      withdrawalSub:
        "Portfólio necessário = meta mensal \u00d7 {multiplier} ({multiple}\u00d7 gasto anual, {swr}% TSR)",
      currentPortfolio: "Portfólio Atual",
      maxWithdrawal: "Resgate Máximo",
      target: "Meta",
      needs: "Necessário",
      optimistic: "Otimista",
      expected: "Esperado",
      pessimistic: "Pessimista",
      probability: "Probabilidade",
      assessment: "Avaliação",
      highConfidence: "Alta confiança",
      likely: "Provável",
      possible: "Possível",
      unlikely: "Improvável",
      fiNumberLabel: "Número FI",
      lowProbabilityHidden:
        "{count} meta(s) com probabilidade de alcance igual ou inferior a 1% estão ocultas nesta tabela.",
      equityTableLabel: "Probabilidades dos marcos de valor do portfólio",
      withdrawalTableLabel: "Probabilidades dos marcos de resgate sustentável",
    },
    fire: {
      sidebarTab: "FIRE",
      title: "MÉTRICAS FIRE",
      retireNow: "SE VOCÊ SE APOSENTASSE HOJE",
      atRetirement: "NA APOSENTADORIA",
      retirementMetricsUnavailable: "Indisponível fora da janela simulada do resultado",
      noRetirementPlanned: "Nenhuma fase de retirada no plano simulado",
      noResult: "Execute uma simulação para ver as métricas FIRE",
      noResultRealEstate: "Execute uma simulação para ver a análise imobiliária",
      metricsTitle: "Métricas FIRE",
      monthlyExpenses: "Despesas Mensais",
      monthlySavings: "Poupança Mensal",
      fiMultiple: "Múltiplo FI",
      fiNumber: "Número FI",
      fiRatio: "Razão FI",
      passiveIncome: "Renda Passiva (p50)",
      expenseCoverage: "Cobertura de Despesas",
      incomeTitle: "Renda Passiva",
      yieldMode: "Rendimento da Renda",
      primaryYieldMode: "Rendimento Principal da Renda",
      comparisonYieldModes: "Comparar no gráfico",
      yieldPresets: { portfolio: "Portfólio", fii: "FII", reit: "REIT", custom: "Personalizado" },
      customYield: "Rendimento Personalizado",
      equityAllocation: "Alocação de Patrimônio",
      targetExpenseCoverage: "Meta de Cobertura das Despesas",
      passiveIncomeChart: "PROJEÇÃO DE RENDA PASSIVA",
      monthlyExpensesLine: "Despesas Mensais",
      targetCoverageLine: "meta de cobertura de {target}×",
      coverageCrossoverSummary: "Anos até cobertura de despesas de {target}×",
      unavailable: "Indisponível",
      optimisticPath: "Otimista (P90)",
      expectedPath: "Esperado (P50)",
      pessimisticPath: "Pessimista (P10)",
      notReachedByYear: "Não alcançada até A{year}",
      coverageCrossoverHelp:
        "P90, P50 e P10 mostram quando cada caminho alcança a meta pela primeira vez; não alcançada significa que não houve cruzamento no horizonte exibido.",
      expectedCoverageLine: "ESPERADO {target}×",
      zeroExpensesUnavailable: "Indisponível — informe as despesas mensais",
      yieldStatus: "rendimento de {yield}%",
      expenseCoverageStatus: "de {expenses}/mês",
      fiMultipleStatus: "{multiple}× as despesas",
      atYearStatus: "no ano {year}",
      historyStatus: "{months} meses de histórico",
      blockStatus: "blocos de {min}–{max} meses",
      retireYearStatus: "aposentadoria no ano {year}",
      capitalGainsStatus: "IR sobre ganho de capital {rate}%",
      chartKeyboardHint: "Use as setas esquerda e direita para inspecionar os pontos do gráfico.",
      passiveIncomeChartDescription:
        "Percentis mensais de renda passiva em poder de compra ajustado pelo {inflationIndex} e rendimentos selecionados comparados às despesas configuradas e à meta de cobertura de {target}×. {keyboardHint} Os valores equivalentes do rendimento principal estão na tabela de renda passiva.",
      rentVsBuy: {
        title: "ANÁLISE ALUGAR VS COMPRAR",
        sectionTitle: "Análise Imobiliária",
        enable: "Ativar Alugar vs Comprar",
        monthlyRent: "Aluguel Mensal Atual",
        mortgageRate: "Taxa do Financiamento",
        mortgageTerm: "Prazo do Financiamento",
        downPayment: "Entrada",
        purchaseYear: "Ano de Compra",
        breakEven: "Preço de Equilíbrio",
        sweetSpot: "Preço Ótimo",
        renting: "Alugando",
        buying: "Comprando",
        buyingMortgage: "Financiamento",
        buyingCash: "À Vista",
        monthsToFI: "Meses até FI",
        propertyPrice: "Preço do Imóvel",
        purchaseMode: "Modo de Compra",
        modeMortgage: "Financiamento",
        modeCash: "À Vista",
        modeBoth: "Ambos",
        chartDescription:
          "Meses até a independência financeira em cada preço de imóvel para aluguel, compra financiada e compra à vista. {keyboardHint}",
        summaryTitle: "Dados do gráfico alugar versus comprar",
      },
    },
    realEstate: {
      title: "ANÁLISE ALUGAR VS COMPRAR",
      loadingTitle: "EXECUTANDO O PLANO IMOBILIÁRIO DOS PAÍSES SELECIONADOS ({n})...",
      loadingDetail: "Análise principal determinística + varredura de preços para cada país",
      shared: {
        title: "CONFIGURAÇÕES",
        initialEquity: "Patrimônio Inicial",
        holdingYears: "Período de Retenção",
        countries: "PAÍSES",
        baseCurrency: "Moeda Base",
        fetchingRates: "Buscando taxas de câmbio...",
        fxError: "Erro na taxa de câmbio",
        usage: "Uso",
        usagePrimary: "Residência principal",
        usageInvestment: "Investimento (locação)",
        vacancyRate: "Taxa de Vacância",
        propertyMgmt: "Taxa de Administração",
        rentalIncomeTax: "IR sobre Aluguel",
        rentalDeductible: "Despesas Dedutíveis",
        percentOfRent: "% do aluguel",
        percentPerYear: "% / ano",
        countryNames: { de: "Alemanha", br: "Brasil" },
        cagrUsing: "Usando {cagr}% da simulação",
        cagrUnavailable: "Execute a simulação primeiro para calcular o CAGR",
        priceCagr: "CAGR do preço: {cagr}% ao ano{currency}",
        yieldAnnualMonthly: "{annual}% ao ano / {monthly}% ao mês",
      },
      countryCard: {
        edit: "Editar",
        done: "Pronto",
        reset: "Restaurar",
        resetTitle: "Restaurar os padrões de 2025 para {country}",
        editTitle: "Editar premissas de {country}",
        doneTitle: "Concluir edição das premissas de {country}",
      },
      errors: {
        persistedConfigInvalid:
          "A configuração imobiliária salva é inválida em {path}. Corrija ou restaure esse campo antes de executar.",
        selectCountry: "Selecione ao menos um país para a análise imobiliária.",
        uniqueCountries: "Os países da análise imobiliária não podem se repetir.",
        invalidFxRate: "A taxa de câmbio deve ser um número finito e positivo em {path}.",
        missingFxPair: "Falta a conversão cambial de {from} para {to}.",
        missingFxValue: "Falta a conversão cambial para {path}.",
        invalidRequest: "Solicitação imobiliária inválida para {country}.",
        upfrontCashExceedsWealth:
          "O desembolso inicial para {country} ({required} {currency}) não pode exceder o patrimônio inicial ({available} {currency}).",
        invalidTaxPolicy:
          "A política de imposto na venda para {country} está incompleta ou incompatível em {path}.",
        invalidRelationship: "A solicitação imobiliária de {country} é inválida em {path}.",
        fxLoading:
          "As taxas de câmbio ainda estão carregando. Aguarde antes de executar a análise imobiliária.",
        fxMissing: "Não é possível executar a análise sem as taxas de câmbio: {error}",
        portfolioCagrMissing:
          "Execute primeiro a simulação do portfólio ou desative o uso do CAGR do portfólio.",
        portfolioCagrCurrencyMismatch:
          "O CAGR do portfólio está em {simulationCurrency}, mas a análise imobiliária está em {analysisCurrency}. Use a mesma moeda ou informe um retorno imobiliário explícito.",
        portfolioCagrStale:
          "O CAGR do portfólio está desatualizado para os dados atuais. Execute novamente a simulação.",
        analysisRequest: "Análise imobiliária para {country}",
        sweepRequest: "Varredura imobiliária para {country}",
      },
      sidebarTabs: {
        property: "IMÓVEL",
        costs: "CUSTOS",
        financing: "FINANCIAMENTO",
        analysis: "ANÁLISE",
      },
      property: {
        title: "Imóvel",
        propertyPrice: "Preço do Imóvel",
        countryPreset: "Padrão por País",
        appreciationMode: "Modo de Valorização",
        inflationLinked: "Atrelado à inflação",
        fixedRate: "Taxa fixa",
        fixedAppreciationRate: "Valorização Real",
        inflationRate: "Inflação Assumida",
      },
      costs: {
        closingTitle: "Custos de Fechamento",
        transferTax: "ITBI / Imposto de Transmissão",
        notary: "Cartório e Registro",
        broker: "Corretagem",
        totalClosing: "Total",
        ongoingTitle: "Custos Recorrentes",
        propertyTax: "IPTU",
        insurance: "Seguro do Imóvel",
        maintenance: "Reserva de Manutenção",
        hoa: "Condomínio",
        rentTitle: "Comparação com Aluguel",
        monthlyRent: "Aluguel Mensal Atual",
        rentGrowth: "Reajuste Anual do Aluguel",
      },
      financing: {
        title: "Financiamento",
        mortgageType: "Tipo de Financiamento",
        types: {
          annuity: "Anuidade Padrão",
          german_annuitat: "Annuitätendarlehen",
          sac: "SAC (amort. const.)",
          price: "Tabela Price",
        },
        mortgageRate: "Taxa de Juros",
        term: "Prazo do Financiamento",
        downPayment: "Entrada",
        tilgung: "Tilgung Inicial",
        sondertilgung: "Sondertilgung",
      },
      analysis: {
        title: "Configurações da Análise",
        holdingPeriod: "Período de Manutenção",
        investmentReturn: "Custo de Oportunidade",
        usePortfolioCagr: "CAGR do Portfólio",
        manualReturn: "Retorno Manual",
        capitalGainsOnSale: "IR sobre Ganho de Capital",
        holdingExemption: "Período de Isenção",
        interestDeductible: "Juros Dedutíveis",
        sellingCost: "Custos de Venda",
        saleTaxTitle: "Imposto na Venda do Imóvel — 2025",
        taxYear: "Ano-calendário",
        germanOwnerUseExemption: "Isenção por uso próprio",
        germanOwnerUseSummary: "Exceção de uso próprio conforme §23 EStG",
        germanInvestmentSummary: "Alíquota marginal de {rate}%; isento após mais de 10 anos",
        marginalSaleTaxRate: "Alíquota marginal pessoal",
        depreciationClaimedAnnual: "Depreciação anual utilizada",
        depreciationClaimedAnnualInfo:
          "Depreciação anual já utilizada para este imóvel de investimento. O modelo alemão de 2025 reduz a base fiscal por este valor explícito nas vendas tributáveis em até dez anos. Informe 0 somente se nenhuma depreciação foi utilizada.",
        brazilRateSummary: "Alíquotas progressivas legais de 15% a 22,5%",
        brazilExemption: "Declaração de isenção brasileira",
        brazilExemptionInfo:
          "Selecione uma isenção somente ao declarar que os fatos legais correspondentes são atendidos. A opção de único imóvel exige venda de até R$ 440.000 e nenhuma outra venda de imóvel nos cinco anos anteriores. O reinvestimento fica limitado a imóvel residencial brasileiro elegível e pode ser usado uma vez a cada cinco anos.",
        brazilExemptionNone: "Sem isenção",
        brazilExemptionUniqueProperty: "Único imóvel; venda até R$ 440.000; limite de cinco anos",
        brazilExemptionResidentialReinvestment: "Reinvestimento residencial em até 180 dias",
        brazilReinvestmentPct: "Valor da venda reinvestido",
        brazilReinvestmentPctInfo:
          "Percentual do valor da venda reinvestido em imóvel residencial brasileiro elegível dentro de 180 dias. O reinvestimento parcial isenta a parcela correspondente do ganho. A elegibilidade e o limite de uma utilização a cada cinco anos continuam sob sua responsabilidade.",
        saleTaxSource: "Fonte",
        germanSaleTaxSource: "§23 EStG; BMF EStH 2025, Anhang 26.",
        brazilSaleTaxSource:
          "Orientação IRPF 2026 da Receita Federal (ano-calendário 2025); Lei 9.250/1995 art. 23; Lei 11.196/2005 art. 39; Lei 13.259/2016.",
        saleTaxCaveat:
          "Resultado apenas para planejamento, não é orientação para declaração. A estimativa segue os fatos selecionados e, nas vendas tributáveis de investimento na Alemanha, sua alíquota marginal; ela não afirma cobrir todos os casos.",
      },
      results: {
        overviewTitle: "VISÃO GERAL: ALUGAR VS COMPRAR",
        breakEvenYear: "Ano de Equilíbrio",
        buyAdvantage: "Compra vs Aluguel Δ",
        monthlyPayment: "Parcela Mensal",
        closingCosts: "Custos de Fechamento",
        yearValue: "{year} ano(s)",
        parameterSummary: {
          property: "Imóvel: {value}",
          mortgage: "Financiamento: {type} {rate}% / {years} ano(s)",
          downPayment: "Entrada: {percent}% ({value})",
          closing: "Custos de fechamento: {percent}%",
          rent: "Aluguel: {value} (+{growth}% / ano)",
          inflation: "Inflação: {percent}%",
          saleTax: "Imposto na venda do imóvel ({year}): {value}",
        },
        wealthComparison: "PATRIMÔNIO: ALUGAR VS COMPRAR",
        cashFlowWaterfall: "COMPOSIÇÃO DO PATRIMÔNIO (COMPRA)",
        monthlyCashFlow: "FLUXO DE CAIXA MENSAL",
        annualCashFlow: "FLUXO DE CAIXA ANUAL",
        monthlyCashFlowTableLabel: "Detalhes mensais ou anuais do fluxo de caixa imobiliário",
        month: "Mês",
        monthTick: "M{value}",
        yearTick: "A{value}",
        showAnnual: "ANUAL",
        showMonthly: "MENSAL",
        sensitivity: "ANÁLISE DE SENSIBILIDADE",
        sensitivityTableLabel: "Matriz de sensibilidade do equilíbrio imobiliário",
        buyNetWorth: "Patrimônio (Compra)",
        rentNetWorth: "Patrimônio (Aluguel)",
        breakEven: "Equilíbrio",
        propertyEquity: "Patrimônio Líquido do Imóvel",
        investmentPortfolio: "Portfólio de Investimentos",
        mortgageBalance: "Saldo Devedor",
        year: "Ano",
        mortgage: "Parcela",
        interest: "Juros",
        principal: "Amortização",
        propTax: "IPTU",
        insurance: "Seguro",
        maint: "Manut.",
        hoa: "Cond.",
        totalBuy: "Total Compra",
        rent: "Aluguel",
        netDiff: "Dif. Líq.",
        cumulative: "Acumulado",
        grossRent: "Aluguel bruto",
        effectiveRent: "Após vacância",
        mgmtFee: "Taxa adm.",
        rentalIncomeTax: "IR",
        netRent: "Aluguel líq.",
        netPropertyCf: "Fluxo líq. imóvel",
        never: "Nunca",
        noResult: "Execute a análise para ver resultados",
        appreciation: "Valorização",
        mortgageRateSens: "Taxa de Juros",
        investReturn: "Retorno Investimento",
        vacancyMgmt: "Vacância + Adm.",
        vacancyShort: "Vac",
        managementShort: "Adm",
        base: "base",
        yearShortValue: "{value}a",
        sensitivityLegend:
          "Ano de equilíbrio em diferentes cenários de premissas. Verde ≤10a, amarelo ≤20a, vermelho >20a ou nunca.",
        downPaymentAmt: "Entrada",
        chartKeyboardHint: "Use as setas esquerda e direita para inspecionar os pontos do gráfico.",
        wealthComparisonDescription:
          "Patrimônio anual de compra versus aluguel, incluindo o valor após venda no cenário do imóvel. {keyboardHint}",
        wealthComparisonSummary: "Dados do gráfico de patrimônio: compra versus aluguel",
        cashFlowWaterfallDescription:
          "Patrimônio líquido anual do imóvel e portfólio de investimentos do comprador comparados ao patrimônio do locatário. {keyboardHint}",
        cashFlowWaterfallSummary: "Dados do gráfico de composição do patrimônio do comprador",
        delta: "Diferença",
        priceSweep: {
          title: "LINHA DO TEMPO FIRE: VARREDURA DE PREÇO",
          renting: "Alugando",
          cash: "Compra à Vista",
          sweetSpot: "Ótimo",
          breakEven: "Equilíbrio",
          yearsToFI: "Anos até FI",
          series: "Cenário",
          propertyPrice: "Preço do Imóvel",
          chartDescription:
            "Meses até a independência financeira ao longo dos preços de imóveis para cada país e financiamento selecionado. {keyboardHint}",
          summaryTitle: "Dados do gráfico da varredura de preços FIRE",
          footnote:
            'Modelo "Venda no FI": verifica se liquidar o imóvel (após custos de venda e impostos) mais o portfólio atinge a meta FI. Abaixo da linha de aluguel = compra acelera o FI.',
        },
      },
    },
  },

  portfolioTab: {
    backtest: "TESTE RETROATIVO",
    optimize: "OTIMIZAR",
    explore: "EXPLORAR",
  },

  taxShell: {
    sidebarTitle: "IMPOSTOS",
    compute: "CALCULAR",
    batchAll: "CALCULAR TODAS",
    computeDisabledReason:
      "Selecione uma análise disponível e associe pelo menos um arquivo de extrato primeiro.",
    tabs: {
      result: "Resultado",
      classifications: "Classificações",
      export: "Exportar",
      reference: "Referência",
    },
    sections: "Seções fiscais",
    views: "Visões do resultado",
    variant: "Variante",
    analyses: "Análises",
    analysesInfo:
      "Cada análise é um conjunto de arquivos de extrato e configurações. O Meridian guarda as análises neste diretório de dados.",
    analysisName: "Nome da análise",
    analysisNamePlaceholder: "Nome da análise...",
    analysisNameInfo:
      "O nome da análise nesta lista. O plug-in fiscal ordena as análises de um lote pelo nome.",
    newAnalysis: "+ Nova análise",
    add: "Adicionar",
    rename: "Renomear",
    delete: "Excluir",
    confirmYes: "Sim",
    confirmNo: "Não",
    deleteAnalysisQuestion: "Excluir esta análise?",
    deleteFileQuestion: "Excluir este arquivo?",
    auto: "auto",
    analysisUnavailable: "indisponível",
    analysisUnavailableBody:
      "Esta análise tem um território que o Meridian não consegue calcular. O Meridian não mostra resultado para ela.",
    noAnalysis: "Crie uma análise para começar.",
    taxYear: "Ano fiscal",
    taxYearInfo: "O plug-in fiscal informa os anos da análise ativa.",
    previousYear: "Ano fiscal anterior",
    nextYear: "Próximo ano fiscal",
    yearHasResult: "Resultado disponível",
    yearNoResult: "Sem resultado",
    sourceFiles: "Arquivos de origem",
    sourceFilesInfo:
      "Envie arquivos de extrato e documentos. O plug-in fiscal verifica cada arquivo antes de guardá-lo.",
    uploadFiles: "Enviar arquivos",
    uploading: "Enviando...",
    assign: "Associar",
    unassign: "Remover",
    unassignedFiles: "Arquivos não associados",
    noSourceFiles: "Nenhum arquivo de origem. Envie um arquivo de extrato para começar.",
    fileMissing: "ausente",
    fileRejected: "O plug-in fiscal recusou este arquivo",
    settings: "Configurações",
    settingsInfo:
      "O plug-in fiscal informa estas configurações. O Meridian as guarda com a análise.",
    yearOutsideRange: "Este ano guardado está fora do intervalo suportado.",
    removeYear: "Remover {year}",
    pluginLoading: "Verificando o plug-in fiscal...",
    notInstalled: "O plug-in fiscal não está instalado",
    notInstalledBody:
      "O proprietário instala o plug-in fiscal por um terminal. Sem ele, o Meridian não mostra resultado fiscal.",
    registryUnreadable: "O registro de plug-ins não pode ser lido",
    registryUnreadableBody:
      "O Meridian não mostra resultado fiscal até conseguir ler o registro de plug-ins.",
    pluginUnreachable: "O Meridian não consegue ler o estado do plug-in",
    pluginNotReady: "O plug-in fiscal não está pronto",
    pluginState: "Estado",
    pluginStates: {
      unconfirmed: "Não confirmado. O proprietário confirma o plug-in em um terminal.",
      crashed: "Parado após um erro",
      incompatible_contract: "Feito para outra versão do contrato",
      unavailable: "Indisponível",
      other: "Não está pronto",
    },
    checkAgain: "Verificar de novo",
    loadIncomplete: "Os dados fiscais não estão carregados.",
    retryLoad: "Tentar de novo",
    noResult: "Sem resultado. Calcule a análise para mostrar um resultado.",
    noViewsForYear: "O resultado não tem visão para este ano.",
    noYear: "Selecione primeiro uma análise com um ano fiscal.",
    exportYear: "Exportar {year}",
    exporting: "Exportando...",
    classificationsUnavailable: "As classificações não estão disponíveis.",
    classificationRefreshing:
      "O Meridian lê as classificações de novo. Calcule de novo depois da alteração.",
    referenceError: "O Meridian não consegue carregar os documentos de referência.",
    referenceSearch: "Pesquisar nos documentos de referência",
    referenceSearchPlaceholder: "Pesquisar nos documentos de referência (2 ou mais caracteres)...",
    referenceSearching: "Pesquisando...",
    referenceSearchInfo:
      "Digite 2 ou mais caracteres para pesquisar nos documentos de referência que o plug-in fiscal fornece. Selecione um resultado para abrir o documento.",
    referenceLoading: "Carregando {title}...",
    tabStoppedSafely: "A aba fiscal foi interrompida com segurança",
    tabUnexpectedRenderError: "A aba fiscal encontrou um erro inesperado de renderização.",
    tabRetry: "Tentar novamente",
    errors: {
      unknown: "O plug-in fiscal recusou a solicitação.",
      unexpected_error: "Ocorreu um erro inesperado.",
      network_error: "O Meridian não consegue acessar o servidor local.",
      invalid_response: "O plug-in fiscal enviou uma resposta que o Meridian não consegue usar.",
      stale_result: "Os dados mudaram durante a solicitação. Calcule de novo.",
      result_mismatch:
        "O resultado não corresponde aos arquivos ou às classificações atuais. Calcule de novo.",
      sources_unknown: "O Meridian não consegue confirmar os arquivos de origem. Calcule de novo.",
      classification_unknown:
        "O Meridian não consegue confirmar as classificações. Calcule de novo.",
      analysis_unavailable: "Selecione primeiro uma análise disponível.",
      no_statements: "Associe primeiro pelo menos um arquivo de extrato.",
      no_result: "Calcule a análise primeiro.",
      internal_error: "O plug-in fiscal falhou ao processar o pedido.",
      registry_changed: "O registro de plug-ins mudou durante o pedido. Tente de novo.",
      plugin_not_registered: "O plug-in fiscal não está instalado.",
      registry_unavailable: "O registro de plug-ins não pode ser lido.",
      territory_mismatch: "A análise pertence a outro território.",
      territory_invalid: "A análise tem um território inválido.",
      invalid_json: "A solicitação não é um JSON válido.",
      invalid_request: "A solicitação não é válida.",
      request_too_large: "A solicitação é grande demais.",
      file_too_large: "Um arquivo é grande demais.",
      invalid_source_name: "Um nome de arquivo não é válido.",
      invalid_multipart: "O envio não é válido.",
      plugin_crashed: "O plug-in fiscal parou.",
      plugin_timeout: "O plug-in fiscal não respondeu a tempo.",
      plugin_protocol_error:
        "O plug-in fiscal enviou uma resposta que o Meridian não consegue usar.",
      unconfirmed: "O proprietário não confirmou o plug-in fiscal.",
      incompatible_contract: "O plug-in fiscal não corresponde a esta versão do Meridian.",
      unavailable: "O plug-in fiscal não está disponível.",
      unsupported_operation: "O plug-in fiscal não aceita esta solicitação.",
      no_activity_year_invalid:
        "Um ano sem atividade guardado está fora do intervalo suportado. Remova-o nas configurações.",
    },
  },

  backtest: {
    title: "TESTE RETROATIVO HISTÓRICO",
    runBacktest: "TESTAR CARTEIRA",
    sidebarTabs: {
      portfolio: "PORTFÓLIO",
      cashflow: "FLUXO DE CAIXA",
      settings: "CONFIGURAÇÕES",
    },
    investment: "Investimento",
    initialAmount: "Valor Inicial",
    portfolioWeights: "Pesos do Portfólio",
    weightsInvalidConfig:
      "Os pesos salvos do portfólio estão malformados. Redefina-os antes de executar o teste retroativo.",
    weightsReset: "Redefinir pesos",
    weightsInfo:
      "Atribua um peso a cada ticker. Uma linha com 0% permanece na configuração, mas é excluída dos downloads e de todos os cálculos. Os pesos podem ultrapassar 100% para portfólios alavancados.",
    contributions: "Aportes Mensais",
    cashflowMode: "Modo de Fluxo de Caixa",
    cashflowNone: "Nenhum",
    monthlyContribution: "Aporte Mensal",
    monthlyAmount: "Valor Mensal",
    inflationAdjust: "Ajustar pela Inflação",
    dateRange: "Período",
    startYear: "Ano Inicial",
    endYear: "Ano Final",
    rebalancing: "Rebalanceamento",
    rebalance: "Rebalancear",
    rebalanceAnnual: "Anual",
    rebalanceQuarterly: "Trimestral",
    rebalanceThreshold: "Por Faixa",
    rebalanceNone: "Nenhum (comprar e manter)",
    riskFreeRate: "Taxa Livre de Risco",
    riskFreeRateLabel: "Taxa Livre de Risco",
    monteCarloBacktest: "Teste retroativo Monte Carlo",
    enableMonteCarlo: "Habilitar teste retroativo Monte Carlo",
    nSimulations: "Nº de Simulações",
    simulationYears: "Anos de Simulação",
    blockMin: "Bloco Mín",
    blockMax: "Bloco Máx",
    mcSeed: "Semente Aleatória",
    mcSeedInfo:
      "Semente de reprodutibilidade. Dados e configurações idênticos com a mesma semente produzem os mesmos caminhos.",
    comparisons: "Comparações",
    compareSpy: "Comparar com S&P 500 (SPY)",
    compareEqual: "Comparar com Pesos Iguais",
    equalWeightBenchmark: "Pesos Iguais",
    rollingWindows: "An\u00e1lise de Janelas M\u00f3veis",
    rollingWindowsInfo:
      "Mostra mudan\u00e7as de regime que as estat\u00edsticas vital\u00edcias escondem. Cada janela habilitada plota Sharpe, CAGR real e queda m\u00e1xima m\u00f3vel ao longo do tempo. Um Sharpe vital\u00edcio plano pode mascarar a queda de 2008\u201310 seguida da alta dos anos 2010 \u2014 a janela m\u00f3vel revela esse padr\u00e3o. Estat\u00edsticas vital\u00edcias n\u00e3o mudam.",
    window3yr: "3 anos (36 meses)",
    window5yr: "5 anos (60 meses)",
    window10yr: "10 anos (120 meses)",
    windowInfo:
      "Adiciona gráficos do índice de Sharpe, do CAGR real e da queda máxima em cada janela móvel de {months} meses. Uma janela precisa de {months} meses de histórico.",
    growthOf: "CRESCIMENTO DE",
    inflationAdjusted: "Ajustado pela Inflação",
    inflationAdjustedInfo:
      "Mostra a carteira e as referências em termos reais. Cada valor é dividido pela inflação desde o primeiro mês: CPI para USD, HICP para EUR.",
    drawdown: "QUEDA DESDE O PICO",
    annualReturns: "RETORNOS ANUAIS",
    annualDividendIncome: "RENDA ANUAL DE DIVIDENDOS",
    statistics: "ESTATÍSTICAS",
    monteCarloTitle: "TESTE RETROATIVO MONTE CARLO",
    monteCarloSub: "{n} simulações, {yr} anos, real",
    annualRebalance: "Rebalanceamento anual",
    buyAndHold: "Buy & hold",
    dividendIncome: "Renda de Dividendos",
    returnLabel: "Retorno",
    partialYear: "ano parcial",
    rateStressRunning: "Teste de estresse",
  },

  optimize: {
    title: "OTIMIZADOR DE PORTFÓLIO",
    runOptimizer: "OTIMIZAR CARTEIRA",
    sidebarTabs: {
      tickers: "TICKERS",
      evaluation: "AVALIAÇÃO",
      settings: "CONFIGURAÇÕES",
    },
    assetsConstraints: "Ativos e Restrições",
    assetGroups: "Grupos de Ativos",
    objective: "Objetivo",
    optimizationGoal: "Meta de Otimização",
    maxSharpe: "Máx Índice de Sharpe",
    maxSortino: "Máx Índice de Sortino",
    maxKelly: "Critério de Kelly (Crescimento Máx)",
    minCVaR: "Mín CVaR (Risco de Cauda)",
    cvarAlphaLabel: "Probabilidade de Cauda (\u03B1)",
    blSection: "Vis\u00f5es Black-Litterman",
    blEnable: "Habilitar vis\u00f5es",
    blAddView: "Adicionar vis\u00e3o",
    blEmptyHint: "Sem vis\u00f5es \u2014 o otimizador volta a usar estimativas hist\u00f3ricas.",
    blNoTickers: "Adicione tickers acima para expressar vis\u00f5es.",
    blInvalidConfig:
      "As vis\u00f5es Black-Litterman salvas est\u00e3o malformadas. Redefina-as antes de executar o otimizador.",
    blResetViews: "Redefinir vis\u00f5es",
    tickersInvalidConfig:
      "Os ativos salvos do otimizador est\u00e3o malformados. Redefina-os antes de executar o otimizador.",
    tickersReset: "Redefinir ativos",
    groupsInvalidConfig:
      "Os grupos de ativos salvos est\u00e3o malformados. Redefina-os antes de executar o otimizador.",
    groupsReset: "Redefinir grupos",
    blExpectedReturn: "Retorno Esperado",
    blOutperfBy: "Desempenho superior",
    blOutperformsBy: "supera",
    blConfidence: "Confian\u00e7a",
    blTau: "\u03C4 a priori",
    blRiskAversion: "Avers\u00e3o ao Risco \u03B4",
    viewTypeAbsolute: "Absoluta",
    viewTypeRelative: "Relativa",
    hrp: "Paridade Hierárquica de Risco (HRP)",
    returnTilt: "Inclinação de Retorno",
    tiltStrength: "Força da Inclinação (κ)",
    tiltOff: "(0 = desligado)",
    monteCarlo: "Monte Carlo",
    bootstrapSamples: "Amostras Bootstrap",
    projectionYears: "Anos de Projeção",
    projectionYearsSuffix: "anos (0=desligado)",
    nProjectionSims: "Nº de Simulações de Projeção",
    recommendedAllocation: "ALOCAÇÃO RECOMENDADA",
    maxSharpeLabel: "Máx Sharpe",
    maxSortinoLabel: "Máx Sortino",
    maxKellyLabel: "Máx Kelly",
    minCVaRLabel: "Mín CVaR",
    cvarSub: "perda mensal de cauda",
    varSub: "quantil mensal",
    expectedReturn: "Retorno Esperado",
    expectedRisk: "Risco Esperado",
    optSharpe: "Sharpe Ótimo",
    optSortino: "Sortino Ótimo",
    convergedLabel: "Convergiu",
    bootstrapProgress: "Bootstrap ({current}/{total})",
    hrpAllocationProgress: "Alocação HRP",
    leverage: "ALAVANCAGEM",
    enableLeverage: "Habilitar Alavancagem",
    maxLeverage: "Alavancagem Máxima",
    borrowRate: "Taxa de Empréstimo",
    leverageRatio: "Alavancagem",
    borrowCost: "Custo Empréstimo",
    leverageFallbacks: "Alternativas",
    cumInterest: "Juros Acum.",
    annualDrag: "Custo Anual de Juros",
    maintenanceMargin: "Margem de Manutenção",
    marginCallAction: "Ação de Chamada de Margem",
    marginCallDeleverage: "Desalavancar total (para 1\u00D7)",
    marginCallPartial: "Parcial (para mín(2\u00D7, alvo))",
    rebalanceMode: "Modo de Rebalanceamento",
    rebalanceThreshold: "Limite",
    rebalanceAnnualLabel: "Anual",
    rebalanceQuarterlyLabel: "Trimestral",
    rebalanceNoneLabel: "Nenhum",
    rebalanceThresholdLabel: "Limite",
    rebalanceSpread: "Diferença de compra e venda / deslizamento",
    transactionCostFixed: "Tarifa fixa por ordem",
    order: "ordem",
    intraMonthProxy: "Proxy Intra-Mês",
    intraMonthMultiplier: "Multiplicador Proxy",
    rateStress: "Cenários de Estresse de Taxa",
    fetchRate: "Usar taxa atual",
    brokerSpread: "Acréscimo da corretora",
    rateBenchmark: "Taxa de referência",
    rateFetchFailed: "Taxa de margem atual indisponível. A taxa de empréstimo não mudou.",
    marginCallAt: "Chamada de margem",
    leverageDrift: "ALAVANCAGEM NO FIM DO MÊS",
    mcLeverageDrift: "DESVIO DE ALAVANCAGEM MC (BANDA p10\u2013p90)",
    leverageMedian: "Alavancagem mediana",
    leverageP10P90: "Banda p10\u2013p90",
    month: "Mês",
    rateStressScenario: "Cenário",
    rateStressRate: "Taxa de Empréstimo",
    rateStressP10: "P10 Final",
    rateStressP50: "P50 Final",
    rateStressP90: "P90 Final",
    rateStressCost: "Custos P50",
    rateStressRuin: "Ruína",
    rateStressMargin: "Chamada de Margem",
    rateStressCagr: "CAGR",
    rateStressDrawdown: "Queda máx.",
    rateStressMarginCall: "chamada de margem",
    rateStressMarginCalls: "chamadas de margem",
    maxLeverageReachedInfo: "Maior razão exposição bruta / patrimônio no fim do mês simulado.",
    backtestMaxLeverageInfo:
      "Maior razão exposição bruta / patrimônio em um fim de mês do teste retroativo.",
    leverageRatioInfo:
      "Exposição bruta / patrimônio alvo da alocação. 1,50× mantém 1,50 em ativos para cada 1 de capital próprio. A parte acima de 1× é emprestada.",
    cumInterestInfo:
      "Total de juros de margem sobre o valor emprestado durante o teste retroativo.",
    annualDragInfo:
      "Total de juros de margem, dividido pelos anos do teste retroativo e pelo valor inicial.",
    marginCallCountInfo:
      "Meses em que patrimônio / exposição bruta ficou abaixo da margem de manutenção, e a ação de chamada de margem foi executada.",
    totalLiquidatedInfo: "Valor total dos ativos vendidos para atender às chamadas de margem.",
    marginCallProbInfo:
      "Parcela das trajetórias de Monte Carlo com uma ou mais chamadas de margem.",
    meanMarginCallsInfo: "Número médio de chamadas de margem em cada trajetória de Monte Carlo.",
    borrowCostInfo:
      "Juros anuais sobre a parte emprestada, como parcela do patrimônio: taxa de empréstimo × (alavancagem − 1).",
    leverageFallbacksInfo:
      "Amostras de bootstrap em que a otimização alavancada não encontrou solução. Nessas amostras, o otimizador resolveu sem alavancagem e depois buscou o nível de alavancagem para esses pesos.",
    convergedInfo:
      "Amostras de bootstrap em que o otimizador encontrou uma alocação viável, do total de amostras. Uma parcela baixa indica restrições difíceis de atender.",
    marginCallCount: "Chamadas de Margem",
    marginCallProb: "Prob. Chamada de Margem",
    maxLeverageReached: "Alav. Máxima",
    totalLiquidated: "Liquidação Forçada",
    transactionCosts: "Custos de Transação",
    transactionCostChipLabel: "Custos",
    projectedTransactionCostChipLabel: "Custos projetados",
    transactionCostChipUnavailable: "indisponíveis",
    transactionCostRatePerYear: "{rate}%/ano",
    transactionCostOrdersPerYear: "{orders} ordens/ano",
    transactionCostModelNote:
      "Modelo desta execução: {spread}% de diferença de compra e venda + {fixed}/ordem.",
    transactionCostChipInfo:
      "Custo de negociação modelado total desta execução. %/ano é esse custo médio por ano como fração do valor inicial (arrasto anual). Ordens conta as compras e vendas executadas.",
    projectedTransactionCostChipInfo:
      "Custo de negociação modelado mediano nas trajetórias simuladas. %/ano é esse custo médio por ano como fração do valor inicial (arrasto anual). Ordens/ano é a média de ordens executadas por ano.",
    transactionCostUnavailableInfo:
      "Este resultado em cache é anterior ao relatório de custos de transação. Execute novamente para calcular os custos de negociação modelados.",
    projectedTransactionCostInfo:
      "Custo de negociação acumulado mediano entre as trajetórias simuladas ao longo da projeção completa de {years} anos, em valores nominais, usando a diferença de compra e venda e a tarifa por ordem configuradas.",
    transactionCostMean: "Média",
    transactionOrders: "ordens",
    transactionCostInitial: "Compras iniciais",
    transactionCostInitialInfo:
      "Ordens iniciais de compra por ativo que estabelecem o portfólio-alvo antes do primeiro retorno de mercado.",
    transactionCostScheduled: "Rebalanceamentos programados",
    transactionCostScheduledInfo:
      "Ordens de compra e venda por calendário que restauram os pesos-alvo na frequência trimestral ou anual configurada.",
    transactionCostThreshold: "Rebalanceamentos por limite",
    transactionCostForced: "Liquidações forçadas",
    transactionCostContributions: "Compras com aportes mensais",
    transactionCostContributionsInfo:
      "Compras por ativo financiadas pelos aportes mensais recorrentes.",
    transactionCostInterest: "Vendas para pagar juros",
    rateStressBase: "Base",
    rateStress200: "+200 pb",
    rateStress400: "+400 pb",
    beastModeTitle: "MODO ALAVANCAGEM",
    beastModeWarning:
      "Você está prestes a habilitar a simulação de alavancagem. Isso modela empréstimo com margem com mecânicas realistas:",
    beastModeBullets: [
      "Rastreamento dinâmico de patrimônio/dívida com juros sobre dívida real",
      "Chamadas de margem quando patrimônio/bruto cai abaixo da margem de manutenção (padrão 25%)",
      "Estimativa da queda intra-mês para detectar violações entre fins de mês",
      "Custos de transação em rebalanceamentos programados, aportes, vendas para pagar juros e liquidações forçadas",
    ],
    beastModeNotModeled:
      "NÃO modelado: cascatas de liquidação intradiária, efeitos de margem cruzada, regras específicas da corretora, risco cambial sobre dívida de margem.",
    beastModeConfirm: "Eu entendo os riscos \u2014 Habilitar",
    beastModeCancel: "Cancelar",
    efficientFrontier: "FRONTEIRA EFICIENTE",
    efficientFrontierLegend: "Fronteira Eficiente",
    individualAssets: "Ativos Individuais",
    optimalPortfolio: "Portfólio Ótimo",
    capitalMarketLine: "Envelope de Alocação de Capital",
    tangencyPortfolio: "Portfólio de Tangência",
    cmlUnavailable: "O envelope de alocação de capital não está disponível para este resultado.",
    cmlUnavailableInvalidPointCount:
      "Envelope de alocação de capital indisponível: a quantidade de pontos do diagnóstico é inválida.",
    cmlUnavailableInfeasibleConstraints:
      "Envelope de alocação de capital indisponível: as restrições selecionadas são inviáveis em toda a faixa de exposição permitida.",
    cmlUnavailableUnsupportedGrossDomain:
      "Envelope de alocação de capital indisponível: as restrições não permitem pelo menos 100% de exposição a ativos de risco.",
    cmlUnavailableUnsupportedFinancingRegime:
      "Envelope de alocação de capital indisponível: nenhum regime compatível de empréstimo ou captação é viável.",
    cmlUnavailableNoPositiveExcess:
      "Envelope de alocação de capital indisponível: nenhum portfólio arriscado factível tem excesso de retorno esperado positivo após os custos de financiamento.",
    cmlUnavailableZeroRiskyExposure:
      "Envelope de alocação de capital indisponível: a solução de tangência não tem exposição arriscada, portanto não existe uma trajetória de alocação em ativos arriscados.",
    cmlUnavailableZeroVolatility:
      "Envelope de alocação de capital indisponível: a solução de tangência tem volatilidade zero, portanto sua inclinação risco-retorno é indefinida.",
    cmlUnavailableMinimumVariance:
      "Envelope de alocação de capital indisponível: não foi possível resolver o extremo de variância mínima sob as restrições.",
    cmlUnavailableMaximumReturn:
      "Envelope de alocação de capital indisponível: não foi possível resolver o extremo de retorno máximo sob as restrições.",
    frontierReturn: "Retorno",
    frontierRisk: "Risco",
    frontierRiskAxis: "Risco (desvio-padrão a.a.)",
    correlationHRP: "MATRIZ DE CORRELAÇÃO HIERARQUICAMENTE CLUSTERIZADA",
    correlationMVO: "MATRIZ DE CORRELAÇÃO DE ATIVOS",
    weightCI: "INTERVALOS DE CONFIANÇA DOS PESOS (BOOTSTRAP P10–P90)",
    weightScenarios: "CENÁRIOS CONJUNTOS FACTÍVEIS DE PESOS (PC1 DO BOOTSTRAP)",
    weightScenarioExplanation:
      "Cada coluna é um portfólio bootstrap observado e completo, selecionado no escore PC1 baixo, mediano ou alto. Todos os cenários respeitam as restrições enviadas; não são limites de confiança por ativo. A PC1 explica {variance}% da variância da alocação.",
    forwardProjection: "PROJEÇÃO FUTURA",
    forwardProjectionSub: "{n} simulações, {yr} anos, real",
    forwardProjectionMetric: "Projeção futura",
    projRuinRate: "Taxa de Ruína",
    projRuinSub: "Parcela das trajetórias projetadas que caiu abaixo de uma unidade monetária.",
    deterministic: "Determinístico",
    bootstrapMethod: "Bootstrap",
    blPosterior: "POSTERIOR BLACK-LITTERMAN",
    blViewsApplied: "{applied}/{requested} visões aplicadas",
    blPosteriorEstimate: "Estimativa posterior Black-Litterman",
    historicalBacktest: "TESTE RETROATIVO HISTÓRICO REALIZADO",
    weightsTableTicker: "Ticker",
    weightsTableWeight: "Peso",
    weightsTableRecommended: "Recomendado",
    weightsTableMedian: "Mediana",
    weightsTableP10: "P10",
    weightsTableP90: "P90",
    weightsTableSpread: "Dispersão",
    weightsTableJointLow: "Conjunto baixo",
    weightsTableJointMedian: "Conjunto mediano",
    weightsTableJointHigh: "Conjunto alto",
    jointScenarioAria: "Cenário {scenario} {weight}%",
    jointScenarioInline: "Conjunto baixo {low}%  \u00B7  mediano {median}%  \u00B7  alto {high}%",
    computingFrontier: "Montando fronteira",
    backtestingAllocation: "Teste retroativo",
    runningProjection: "Projetando",
  },

  explore: {
    inspectClusters: "Explorar grupos",
    cutValue: "Alvo {target}; {actual} grupos exibidos",
    restoreAutoCut: "Restaurar corte automático",
    restoreRunCut: "Restaurar corte original",
    inspectingCut: "Corte exploratório.",
    originalCut: "Corte original da execução.",
    sameTree:
      "Mesmo histórico e árvore. Sem reexecutar; resumos e estabilidade acompanham o corte.",
    tiedCut: "Alturas de união empatadas: k = {target} gera {actual} grupos.",
    oneGroup: "Um grupo: separação indefinida",
    highlightCluster: "Destacar grupo {id}",
    summaryContext:
      "Grupos de ETFs com padrões semelhantes de retornos mensais — não são carteiras recomendadas. Estatísticas usam o histórico comum em {currency}; médias dos membros têm pesos iguais.",
    branchHint:
      "Passe o mouse para visualizar. Clique em um ramo para mantê-lo selecionado; clique novamente nele ou fora do dendrograma para limpar. Esc também limpa.",
    branchMembers: "Ramo: {count} ETFs · altura de união {height}",
    branchKeyboard:
      "Acima: pai; Abaixo: filho; Esquerda/Direita: irmão; Home/End: primeiro/último ramo; Enter/Espaço: selecionar; Esc: limpar.",
    selectedBranch: "Ramo selecionado: {count} ETFs · altura de união {height}",
    expandAll: "Expandir tudo",
    collapseAll: "Recolher tudo",
    showEtfNames: "Mostrar nomes dos ETFs",
    title: "CLUSTERIZAÇÃO DO UNIVERSO DE ETFs",
    runClustering: "CLUSTERIZAR ETFs",
    rerun: "RE-EXECUTAR",
    categories: "CLASSES DE ATIVOS",
    categoriesInvalidConfig:
      "A sele\u00e7\u00e3o salva de classes de ativos est\u00e1 malformada. Redefina-a antes de executar a explora\u00e7\u00e3o.",
    categoriesReset: "Redefinir classes de ativos",
    selectAll: "Todos",
    selectNone: "Nenhum",
    settings: "CONFIGURAÇÕES",
    minHistory: "Histórico Mín. (anos)",
    linkageMethod: "Método de Ligação",
    ward: "Ward (recomendado)",
    complete: "Completo",
    average: "Média",
    nClusters: "Clusters",
    autoGap: "Auto (hierarquia validada)",
    maxClusters: "Máx. Clusters",
    stabilitySamples: "Amostras Bootstrap da Hierarquia",
    downloading: "BAIXANDO & CLUSTERIZANDO ETFs...",
    downloadHint:
      "A primeira execução baixa os históricos de preços dos ETFs. Pode levar 2-3 minutos.",
    tickersAnalyzed: "Tickers",
    tickersUsed: "Universo de ETFs",
    clustersFound: "Clusters",
    silhouetteLabel: "Silhueta",
    historyLabel: "Histórico",
    categoryNames: {
      "US Large Cap": "Ações EUA de grande porte",
      "US Mid Cap": "Ações EUA de médio porte",
      "US Small Cap": "Ações EUA de pequeno porte",
      "Intl Developed": "Mercados desenvolvidos ex-EUA",
      "Emerging Markets": "Mercados emergentes",
      "US Sectors": "Setores dos EUA",
      "US Govt Bonds": "Títulos do governo dos EUA",
      "US Corp/Agg Bonds": "Títulos corporativos e agregados dos EUA",
      "Intl Bonds": "Títulos internacionais",
      Commodities: "Matérias-primas",
      REITs: "Fundos imobiliários",
      "Global / Multi-Asset": "Global / multiativos",
      Alternatives: "Alternativos",
      "Dividend / Income": "Dividendos / renda",
      "Factor / Smart Beta": "Fatores / beta inteligente",
    },
    clusterSummary: "RESUMO DOS CLUSTERS",
    clusterDetails: "DETALHES DOS CLUSTERS",
    correlationClustered: "MATRIZ DE CORRELAÇÃO CLUSTERIZADA",
    advanced: "AVANÇADO",
    etfsSelected: "{count} ETFs selecionados",
    categoryInfo:
      "Selecione para incluir os {count} ETFs de {category} no agrupamento. O número à direita é a quantidade de ETFs desta classe.",
    downloadingTicker: "Baixando {ticker} ({current}/{total})",
    downloadDone: "Dados prontos",
    loadingTickers: "Carregando históricos",
    hierarchyBootstrapProgress: "Hierarquia ({current}/{total})",
    stabilityProgress: "Robustez ({current}/{total})",
    clustering: "Clusterizando",
    selectCategoryToRun: "Selecione ao menos uma classe de ativos.",
    universeLoadError: "Não foi possível carregar o universo de ETFs.",
    etfCount: "{count} ETFs",
    clusterCount: "{count} clusters",
    clusterCountShown: "{count} exibidos",
    clusterCountEstimated: "{count} clusters selecionados automaticamente",
    autoClustering: "Clusterização automática",
    fixedClustering: "Clusterização fixa",
    bootstrapHistories: "{count} históricos",
    universeExcluded: "{count} excluídos",
    universeExcludedHistory: "{count} excluídos · histórico insuficiente",
    universeExcludedUnavailable: "{count} excluídos · indisponíveis",
    universeExcludedMixed: "{count} excluídos · vários motivos",
    universeAllClustered: "Todos clusterizados",
    universeAllUsed: "Todos os {used} ETFs foram clusterizados.",
    universeHistoryExcluded:
      "{used} clusterizados; {history} excluídos por histórico insuficiente.",
    universeUnavailable: "{used} clusterizados; {unavailable} indisponíveis.",
    universeHistoryAndUnavailable:
      "{used} clusterizados; {history} sem histórico; {unavailable} indisponíveis.",
    universeLegacyExcluded: "{used} clusterizados; {excluded} excluídos.",
    clustersShown: "Clusters exibidos",
    clustersEstimated: "Clusters selecionados automaticamente",
    unavailable: "indisponível",
    clusterCountAdjusted:
      "Execução original: foram solicitados {requested} clusters; o alvo viável foi {target}, e a hierarquia produziu {actual}.",
    clusterCountHierarchyCollapsed:
      "Execução original: o método automático selecionou {target} clusters, mas a hierarquia produziu {actual}.",
    automaticSelectionInconclusive: "A contagem automática de clusters é inconclusiva",
    automaticSelectionUnverified: "A contagem automática de clusters não foi verificada",
    automaticUnverified:
      "Este resultado salvo é anterior às evidências atuais da seleção automática. Execute Explorar novamente antes de confiar no corte com {actual} clusters.",
    automaticElbowRejected:
      "Execução original: o modo Auto não conseguiu certificar uma contagem de clusters porque {reason}. Seu corte com {actual} clusters não é um ótimo certificado; inspecionar outro corte não altera essa evidência.",
    elbowDiagnosticTitle: "VALIDAÇÃO MONTE CARLO DA HIERARQUIA",
    elbowDiagnosticLoading: "Carregando a validação da hierarquia...",
    elbowDiagnosticUnavailable:
      "Este resultado não contém evidências completas e internamente consistentes da validação do cotovelo. Execute Explorar novamente.",
    elbowDiagnosticRule:
      "O modo Auto só aceita um cotovelo quando ele permanece na mesma vizinhança entre limites de busca aninhados e seu limite inferior bootstrap unilateral de 95% supera 50%.",
    elbowStatusSelected: "Aprovado pela validação de históricos dependentes",
    elbowStatusNoObserved: "Nenhum cotovelo observado positivo",
    elbowStatusCapUnstable: "O cotovelo muda com o limite da busca",
    elbowStatusBootstrapUnavailable: "Monte Carlo de históricos dependentes indisponível",
    elbowStatusBootstrapUnstable: "O suporte dos históricos dependentes é insuficiente",
    elbowStatusUnverified: "Status da validação indisponível",
    elbowObservedCandidate: "Candidato observado",
    elbowSearchCaps: "Limites de busca concordantes",
    elbowHistorySupport: "Suporte dos históricos",
    elbowLowerBound: "Limite inferior de 95% / exigido",
    elbowBend: "Curvatura acima da corda",
    elbowCurveLabel: "Diagnóstico da curvatura do cotovelo. Candidato {candidate}.",
    elbowDistributionLabel: "Candidatos à contagem de clusters nos históricos bootstrap.",
    elbowBootstrapHistories: "Históricos bootstrap",
    elbowCandidate: "Candidato",
    elbowCapAudit: "Auditoria dos limites de busca aninhados",
    elbowLocationAgrees: "Localização concorda",
    silhouetteValue: "Silhueta {value}",
    droppedCount: "{count} descartados",
    downloadFailedCount: "{count} indisponíveis",
    historyDroppedCount: "{count} sem histórico suficiente",
    strongSeparation: "Separação forte",
    reasonable: "Razoável",
    weakStructure: "Estrutura fraca",
    stable: "Estável",
    moderate: "Moderada",
    unstable: "Instável",
    stabilityQuality: "Qualidade da estabilidade",
    robust: "Robusta",
    acceptable: "Aceitável",
    fragile: "Frágil",
    representativeMethod: "Seleção do representante",
    chooseRepresentative: "Escolha um método de seleção.",
    representative: "Representante por correlação",
    etfAum: "Maior ETF (AUM)",
    mostTraded: "Mais negociado",
    tradingLegacy:
      "Execute o agrupamento uma vez para habilitar Mais negociado neste resultado antigo.",
    etfAumSource: "Patrimônio ETF: comparador Vanguard · data-base indisponível",
    largestFundProxy: "Valor de mercado (proxy)",
    fundAssetsMissing: "Porte indisponível",
    etfAumMissing: "AUM indisponível",
    categoriesHeader: "Categorias",
    members: "Membros",
    avgCorrelation: "Correlação média dos pares",
    avgReturn: "Retorno médio dos membros",
    avgVolatility: "Volatilidade média dos membros",
    stability: "Estabilidade",
    coAssociationMatrix: "MATRIZ DE COASSOCIAÇÃO",
    coAssociationDescription:
      "Frequência com que cada par pertence ao mesmo cluster nos {count} históricos bootstrap.",
    coAssociationSessionOnly:
      "O mapa de coassociação existe apenas nesta sessão para manter limitado o tamanho dos resultados persistidos da Estratégia. Execute Explorar novamente para reconstruí-lo após recarregar.",
    rarelyTogether: "Raramente juntos",
    sometimes: "Às vezes",
    alwaysTogether: "Sempre juntos",
    clusterLabel: "Cluster {id}",
    negative: "Negativa",
    zero: "Zero",
    positive: "Positiva",
    dendrogram: "DENDROGRAMA",
    distance: "Distância de ligação",
    zoomIn: "Ampliar",
    zoomOut: "Reduzir",
    fitWidth: "Ajustar à largura",
  },

  exploreInfo: {
    representativeMethod:
      "Alterne na hora: o ETF mais típico do grupo ou o de maior atividade de negociação. Usa a mesma execução salva.",
    mostTraded:
      "Maior mediana do valor diário negociado em USD em 60 pregões até o fim dos dados analisados. Atividade, não patrimônio ou liquidez.",
    tradingPartial: "Maior entre os ETFs com dados completos de volume negociado.",
    tradingTie: "Atividade de negociação empatada; usada a ordem dos códigos.",
    tradingUnavailable: "Nenhum membro tem volume positivo e completo nos 60 pregões.",
    etfAum:
      "Maior AUM informado da classe ETF. Dados ausentes são excluídos; empates usam a ordem dos códigos.",
    etfAumPartial: "Maior entre os ETFs com AUM informado.",
    etfAumTie: "AUM empatado na precisão informada; usada a ordem dos códigos.",
    showEtfNames:
      "Mostra nomes abaixo dos códigos. Passe o mouse sobre nomes abreviados para lê-los por inteiro.",
    inspectClusters:
      "Inspecione até k grupos sem reexecutar. Ramos empatados podem gerar menos grupos. Cortes manuais não alteram a evidência original do modo Auto.",
    representative:
      "ETF mais central pela distância média de correlação ao grupo (medoide). Não é uma recomendação de investimento.",
    largestFundProxy:
      "Maior patrimônio do fundo em USD informado pelo Yahoo; pode incluir classes não ETF. Sem vencedor se faltar o porte de algum membro. Empates seguem a ordem dos tickers.",
    categories:
      "Categorias presentes neste grupo. O agrupamento usa retornos, não os rótulos das categorias.",
    assetClasses:
      "Grupos da lista de ETFs embutida. A aba Explorar agrupa os ETFs das classes selecionadas. O número é a quantidade de ETFs de cada classe.",
    history:
      "Meses de retornos mensais que o agrupamento usa. A linha abaixo mostra o primeiro e o último mês.",
    members: "Quantidade de ETFs neste grupo no corte exibido.",
    avgCorrelation:
      "Correlação média de Pearson entre pares distintos do grupo, não com o representante. Maior significa movimentos mais parecidos; um único ETF não tem par.",
    avgReturn:
      "Média dos retornos anualizados dos membros: retorno total médio mensal × 12. Média aritmética, não CAGR nem previsão.",
    avgVolatility:
      "Média das volatilidades anualizadas dos membros: desvio-padrão amostral mensal × √12. Risco individual dos ETFs, não da carteira.",
    dendrogram:
      "Ramos unem históricos de retornos semelhantes; cores mostram os grupos. A altura é distância de ligação, não correlação, e pode superar 1.",
    minHistory:
      "Histórico mínimo de sobreposição necessário. ETFs com menos dados são descartados. Maior = menos ETFs, mas correlações mais confiáveis.",
    linkageMethod:
      "Ward minimiza a variância intra-cluster (clusters balanceados e interpretáveis). Completo usa a distância máxima entre pares. Média usa a distância média.",
    nClusters:
      "0 usa Auto após validação dos limites de busca e bootstrap. Defina 1 a 30 para fixar o número máximo de grupos.",
    maxClusters:
      "Máximo de grupos testados pelo modo Auto. O cotovelo escolhido precisa se manter estável em buscas menores.",
    silhouette: "Separação dos clusters (-1 a 1). Maior é melhor; \u22650,5 é forte.",
    stabilitySamples:
      "Históricos em blocos circulares para validar Auto e medir a estabilidade dos grupos. Mais históricos reduzem o erro de Monte Carlo; 0 desativa ambas as verificações.",
    ari: "Consistência das atribuições nos históricos alternativos. Maior é melhor; \u22650,8 é estável.",
    stabilityQuality: "Silhueta média nos históricos alternativos. \u22650,4 é robusta.",
    clusterStability:
      "Fração média dos históricos bootstrap em que os pares ficam juntos neste k. Maior indica mais consistência. Em k=1, a concordância é automática; ETFs isolados mostram —.",
  },

  stockSelection: {
    quality: "QUALIDADE",
    valuation: "AVALIAÇÃO",
    unavailable: "Indisponível",
    currencyContext: "Moeda: {currency}",
    addTickerInfo:
      "Digite o símbolo de um ticker, por exemplo AAPL ou HGLG11. O provedor de dados ativo verifica o símbolo. O botão + adiciona um símbolo válido à lista de acompanhamento.",
    searchInfo:
      "Mostra apenas as linhas cujo ticker ou nome da empresa contém este texto. O filtro não altera os resultados.",
    noResultsForType: "Nenhum resultado nesta categoria.",
    rowUnavailable: "Indisponível",
    repairSavedState: "Repare o estado salvo inválido da Seleção de Ações antes de executar.",
    providerTickerUnsupported:
      "Estes tickers não são compatíveis com {provider}: {tickers}. Remova ou substitua antes de executar.",
    invalidValuationParameter: "Corrija o parâmetro de avaliação inválido antes de executar.",
    invalidSmaPeriod: "Informe uma quantidade de períodos de análise de 2 a 20 antes de executar.",
    resetSavedState: "REDEFINIR ESTADO SALVO",
    resetRankingSettings: "REDEFINIR RANKING",
    qualityStale:
      "Estes resultados de qualidade foram produzidos com outra seleção de fontes, lista de acompanhamento, provedor ou configuração de períodos de análise. Execute novamente antes de usá-los.",
    valuationPillarStale:
      "Os resultados de avaliação em cache estão desatualizados; o pilar Valor fica indisponível até uma nova avaliação.",
    valuationStale:
      "Estes resultados de avaliação foram produzidos com outros tickers, configurações, entradas do provedor ou outra versão do cálculo. Execute novamente antes de usá-los.",
    curatedFiiSubsets: "SUBCONJUNTOS CURADOS DE FIIs BRASILEIROS",
    persistence: {
      malformed: "O estado salvo de {label} está malformado.",
      saveFailed: "Não foi possível salvar {label}.",
      invalidChoice: "O estado salvo de {label} é inválido; esperado: {expected}.",
      categoryChoices: "Ações, Financeiras, REITs, FIIs, ETFs ou Erros",
      viewChoices: "Resultados ou Instruções",
      rankingPillarsInvalid:
        "As configurações salvas dos pilares de classificação são inválidas; Qualidade, Crescimento, Momento e Valor devem ser verdadeiro ou falso.",
    },
    qualitySidebar: {
      addTicker: "Adicionar ticker",
      tickerSymbol: "Símbolo do ticker",
      tickerPlaceholder: "ex.: AAPL, HGLG11",
      addValidatedTicker: "Adicionar ticker validado",
      validating: "Validando...",
      invalidTicker: "Ticker inválido",
      validationUnavailable: "Não foi possível validar este ticker. Tente novamente.",
      settings: "Configurações",
      smaPeriods: "PERÍODOS DE ANÁLISE",
      smaInfo:
        "Horizonte exato compartilhado de Qualidade. N significa N pares de F-Score (exigindo N+1 demonstrativos), N observações anuais de lucro e N anos de preços mensais completos. Horizontes incompletos ficam indisponíveis. Padrão: yfinance 3; Sharadar 10.",
      smaAria: "Períodos da análise de Qualidade",
      editSmaAria: "Editar períodos da análise de Qualidade",
      editSmaTitle: "Editar períodos de análise",
      periodsDefault: "períodos (padrão)",
      periods: "períodos",
      smaRange: "Informe um número inteiro de 2 a 20.",
      sources: "Fontes",
      indices: "ÍNDICES",
      sourceSelected: "{count} fonte selecionada",
      sourcesSelected: "{count} fontes selecionadas",
      plusWatchlist: " + {count} na lista de acompanhamento",
      cancel: "CANCELAR",
      watchlist: "Lista de acompanhamento ({count})",
      emptyWatchlist:
        "Ainda não há tickers na lista de acompanhamento. Marque uma estrela nos resultados para adicioná-los aqui.",
      removeFromWatchlist: "Remover {ticker} da lista de acompanhamento",
      remove: "Remover",
    },
    valuationSidebar: {
      watchlistTab: "ACOMPANHAMENTO",
      settingsTab: "CONFIGURAÇÕES",
      addTicker: "Adicionar ticker",
      tickerSymbol: "Símbolo do ticker",
      tickerPlaceholder: "ex.: AAPL, HGLG11",
      addValidatedTicker: "Adicionar ticker validado",
      validating: "Validando...",
      invalidTicker: "Ticker inválido",
      validationUnavailable: "Não foi possível validar este ticker. Tente novamente.",
      tickers: "Tickers ({count})",
      noTickers: "Ainda não há tickers adicionados.",
      addToWatchlist: "Adicionar {ticker} à lista de acompanhamento",
      removeFromWatchlist: "Remover {ticker} da lista de acompanhamento",
      addToWatchlistTitle: "Adicionar à lista de acompanhamento",
      removeFromWatchlistTitle: "Remover da lista de acompanhamento",
      valuationModelFor: "Modelo de avaliação para {ticker}",
      valuationModel: "Modelo de avaliação",
      automatic: "Automático",
      excessReturn: "Retorno Excedente",
      removeTicker: "Remover {ticker}",
      remove: "Remover",
      valuationParameters: "Parâmetros de Avaliação",
      perpetualGrowthRate: "Taxa de Crescimento Perpétuo",
      projectionYears: "Anos de Projeção",
      yearsSuffix: "anos",
      brGrowthRate: "Taxa de Crescimento BR (FIIs)",
      signalThresholds: "Limiares dos Sinais",
      undervaluedBelow: "Subvalorizado abaixo de (P/FV)",
      overvaluedAbove: "Sobrevalorizado acima de (P/FV)",
      thresholdOrder: "O limiar de subvalorização deve ser menor que o de sobrevalorização.",
    },
    qualityTable: {
      columns: {
        star: "★",
        ticker: "Ticker",
        sector: "Setor",
        price: "Preço",
        f_score: "F-Score",
        f_score_sma: "F-SMA",
        eps_momentum: "Mom. LPA",
        price_momentum: "Mom. Preço",
        pe_ratio: "P/L",
        peg_ratio: "PEG",
        rank_quality: "#Qual",
        rank_value: "#Val",
        rank_momentum: "#Mom",
        rank_growth: "#Cresc",
        rank: "Classif.",
        roe: "ROE",
        earnings_plus_da_per_share: "LL+D&A/Cota",
        earnings_plus_da_momentum: "Mom. Proxy",
        name: "Nome",
        segmento: "Segmento",
        gestor: "Gestor",
        valor_patrimonial: "VP",
        p_vp_computed: "P/VP",
        dy_12m: "DY%",
        beta: "Beta",
        coe_damo: "CoE",
        p_pv_damo: "P/PV",
        p_vp_score: "#P/VP",
        p_pv_score: "#P/PV",
        total_score: "Pontuação",
        total_rank: "Classif.",
        warnings: "Status da triagem",
      },
      info: {
        coe_damo:
          "Custo de capital por ticker: taxa livre de risco do Treasury de 10 anos + beta × ERP dos EUA + prêmio de risco-país do Brasil.",
        p_pv_damo:
          "Preço dividido pelo valor presente do modelo H usando o custo de capital aditivo de Damodaran exibido.",
      },
      addToWatchlist: "Adicionar {ticker} à lista de acompanhamento",
      removeFromWatchlist: "Remover {ticker} da lista de acompanhamento",
    },
    valuationTable: {
      columns: {
        star: "★",
        refresh: "⟳",
        ticker: "Ticker",
        name: "Nome",
        price: "Preço",
        fair_value: "Valor Justo",
        fv_range: "Inferior / Superior",
        price_to_fair_value: "P/FV",
        signal: "Sinal",
        dividend_yield: "Rend. Div.",
        cost_of_equity: "CoE",
        model: "Modelo",
        pe_ratio: "P/L",
        pe_history: "P/L vs 5a",
        peg_ratio: "PEG",
        implied_growth: "Cresc. Impl.",
        implied_coe: "CoE Impl.",
        implied_cap_years: "Anos CAP",
        book_value_per_share: "VP/Ação",
        price_to_tangible_book: "P/VPT",
        excess_return_spread: "Spread",
        earnings_plus_da_per_share: "LL+D&A/Cota",
        p_earnings_plus_da: "P/(LL+D&A)",
        price_to_book: "P/VP",
      },
      info: {
        price_to_fair_value:
          "Preço / Valor Justo. Abaixo de 1,0 significa negociação abaixo do valor intrínseco estimado.",
        cost_of_equity:
          "Custo de Capital Próprio (CAPM). Ações dos EUA: Rf + β×ERP. Ativos brasileiros: Rf dos EUA + β×ERP + CRP, com o prêmio de risco-país adicionado separadamente.",
        model:
          "Modelo de avaliação: FCFE (ações), DDM (FIIs/REITs), Retorno Excedente (bancos), Nenhum (ETFs).",
        implied_growth: "Taxa de crescimento do DCF reverso implícita no preço atual de mercado.",
        book_value_per_share:
          "Valor patrimonial por ação, base de capital próprio do modelo de Retorno Excedente para instituições financeiras.",
        price_to_tangible_book:
          "Preço / Valor Patrimonial Tangível (patrimônio menos ágio e intangíveis). Abaixo de 1 pode indicar subvalorização de um banco sólido.",
        excess_return_spread:
          "Spread de retorno excedente (ROE − CoE). Positivo significa que o banco rende acima do custo de capital.",
        earnings_plus_da_per_share:
          "Lucro líquido mais D&A total por cota. Esta proxy disponível no provedor não é o FFO Nareit porque faltam os ajustes imobiliários necessários.",
        p_earnings_plus_da:
          "Preço dividido pela proxy explícita LL+D&A. Não compare com faixas de P/FFO do setor.",
        price_to_book: "Razão preço/valor patrimonial informada para o FII.",
      },
      addToWatchlist: "Adicionar {ticker} à lista de acompanhamento",
      removeFromWatchlist: "Remover {ticker} da lista de acompanhamento",
    },
    stateLabels: {
      valuationResult: "resultado da Avaliação",
      mode: "modo da Seleção de Ações",
      sourceSelection: "seleção de fontes",
      smaPeriod: "período de análise",
      selectedProvider: "provedor selecionado",
      qualityCategory: "categoria do resultado de Qualidade",
      valuationCategory: "categoria do resultado de Avaliação",
      qualityView: "visualização de Qualidade",
      valuationView: "visualização de Avaliação",
      rankingPillars: "configurações dos pilares de classificação",
    },
    errors: {
      currentFiiArtifactUnavailable: "O artefato atual de gestores de FII está indisponível.",
      savedQualityMalformed: "O resultado salvo de Qualidade está malformado.",
      savedSourceMalformed: "A seleção de fontes salva está malformada.",
      savedSmaInvalid: "A quantidade salva de períodos de análise é inválida.",
      savedQualityRequestDigest:
        "O resumo da solicitação de Qualidade salva não corresponde à carga útil.",
      savedQualityResultDigest:
        "O resumo do resultado de Qualidade salvo não corresponde às linhas.",
      savedIndexArtifact:
        "Os membros do índice salvos não correspondem mais ao artefato identificado pelo hash do conteúdo.",
      savedFiiArtifact:
        "Os gestores de FII salvos não correspondem mais ao artefato do repositório.",
      savedQualityProvenance: "Não foi possível verificar a proveniência de Qualidade salva.",
      qualityRequestDigest: "O resumo da solicitação de Qualidade não corresponde à carga útil.",
      qualityResultDigest: "O resumo do resultado de Qualidade não corresponde às linhas.",
      qualitySave: "Não foi possível salvar o resultado de Qualidade.",
      qualityClear: "Não foi possível limpar o resultado de Qualidade salvo.",
      savedValuationDigest:
        "O resumo da solicitação de Avaliação salva não corresponde à carga útil.",
      savedModeInvalid: "O modo salvo da Seleção de Ações é inválido.",
      streamIdentity: "A identidade da solicitação do stream de triagem não corresponde.",
      streamProvenance: "A proveniência da solicitação do stream de triagem está ausente.",
      streamStart: "O stream de triagem não começou com um quadro inicial autenticado.",
      streamRequestDigest:
        "O resumo da solicitação do stream de triagem não corresponde à solicitação enviada.",
      streamMixedIdentity: "O stream de triagem misturou identidades de solicitação.",
      streamAfterTerminal: "O stream de triagem emitiu um quadro após o quadro terminal.",
      streamProgress: "A sequência de progresso do stream de triagem é inconsistente.",
      streamResultSequence: "A sequência de resultados do stream de triagem é inconsistente.",
      streamResultDigest: "O resumo do resultado do stream de triagem não corresponde à linha.",
      streamCompletion: "Os metadados de conclusão do stream de triagem são inconsistentes.",
      streamFiiIdentity:
        "O stream de triagem alterou a identidade do mercado de FII após publicar linhas.",
      streamMalformedFrame: "O stream da Seleção de Ações retornou um quadro malformado.",
      streamMalformedFinalFrame:
        "O stream da Seleção de Ações retornou um quadro final malformado.",
      streamInvalidUtf8: "O stream da Seleção de Ações retornou codificação de texto inválida.",
      streamInvalidFinalUtf8:
        "O stream da Seleção de Ações retornou codificação de texto inválida no quadro final.",
      streamNonFiniteFrame: "O stream da Seleção de Ações retornou um valor numérico não finito.",
      screeningFailed: "A triagem falhou.",
      unknownStreamFrame: "Quadro desconhecido no stream de triagem: {type}",
      streamNoTerminal: "O stream de triagem terminou sem um quadro terminal.",
      screeningCompleteness: "O resultado da triagem falhou na validação de completude do cliente.",
      screeningValidatedDigest:
        "O resumo da solicitação do resultado da triagem não corresponde à solicitação validada.",
      sourceSuperseded: "A resolução das fontes da Seleção de Ações foi substituída.",
      indexProvenance: "A proveniência dos membros do índice é inválida ou está desatualizada.",
      fiiProvenance: "A proveniência do universo de FIIs é inválida.",
      cohortEvidence: "A evidência da coorte da Seleção de Ações é inconsistente.",
      valuationIdentity: "A identidade da solicitação da resposta de Avaliação não corresponde.",
      valuationValidatedDigest:
        "O resumo da solicitação do resultado da Avaliação não corresponde à solicitação validada.",
    },
    fScoreCriteria: {
      groups: {
        Profitability: "Rentabilidade",
        Leverage: "Alavancagem",
        Efficiency: "Eficiência",
        Shareholder: "Acionista",
        Capital: "Capital",
        Earnings: "Resultados",
        "NI+D&A proxy": "Proxy LL+D&A",
      },
      labels: {
        roa_positive: "ROA > 0",
        cfo_positive: "FCO > 0",
        delta_roa_positive: "ΔROA > 0",
        accruals_quality: "FCO > ROA (accruals)",
        delta_leverage_neg: "ΔAlavancagem < 0",
        current_ratio_above_thresh: "Liquidez corrente > 1,2",
        delta_current_ratio_pos: "ΔLiquidez corrente > 0",
        no_dilution: "Sem diluição de ações",
        net_debt_ebitda_ok: "Dívida líquida/EBITDA ≤ 1",
        gross_margin_above_thresh: "Margem bruta > 20%",
        delta_gross_margin_pos: "ΔMargem bruta > 0",
        delta_asset_turnover_pos: "ΔGiro do ativo > 0",
        equity_positive: "Patrimônio > 0",
        delta_equity_pos: "ΔPatrimônio > 0",
        eps_positive: "LPA > 0",
        delta_eps_pos: "ΔLPA > 0",
        net_income_positive: "Lucro líquido > 0",
        delta_net_income_pos: "ΔLucro líquido > 0",
        roe_positive: "ROE > 0",
        delta_roe_pos: "ΔROE > 0",
        ffo_per_share_positive: "LL+D&A/cota > 0",
        delta_ffo_per_share_pos: "ΔLL+D&A/cota > 0",
      },
    },
    configErrors: {
      notObject: "A configuração não é um objeto.",
      watchlistNotList: "A lista de acompanhamento não está no formato de lista.",
      watchlistLimit: "A lista de acompanhamento excede o limite de tickers aceito.",
      invalidTicker: "A lista de acompanhamento contém um ticker inválido.",
      invalidEntry: "A lista de acompanhamento contém uma entrada inválida.",
      starredMalformed: "Os tickers marcados com estrela estão malformados.",
      starredLimit: "Os tickers marcados com estrela excedem o limite aceito.",
      starredOutsideWatchlist:
        "Os tickers marcados com estrela devem pertencer à lista de acompanhamento.",
      valuationMissing: "As configurações de Avaliação estão ausentes.",
      qualityMalformed: "As configurações de Qualidade estão malformadas.",
      perpetualGrowth:
        "A “Taxa de crescimento perpétuo” salva é inválida; esperado um número finito entre -5% e 10%.",
      projectionYears: "Os “Anos de projeção” salvos são inválidos; esperado um inteiro de 1 a 50.",
      brazilGrowth:
        "A “Taxa de crescimento do Brasil” salva é inválida; esperado um número finito entre -5% e 20%.",
      undervaluedThreshold:
        "O limiar salvo “Subavaliada abaixo de” é inválido; esperado um número finito maior que 0 e menor que 2.",
      overvaluedThreshold:
        "O limiar salvo “Sobreavaliada acima de” é inválido; esperado um número finito maior que 0 e menor que 2.",
      thresholdOrder:
        "Os limiares de avaliação salvos são inválidos; “Subavaliada abaixo de” deve ser menor que “Sobreavaliada acima de”.",
      legacyMigration: "Não foi possível migrar a configuração legada salva da Seleção de Ações.",
      savedMalformed: "A configuração salva da Seleção de Ações está malformada.",
      saveFailed: "Não foi possível salvar a configuração da Seleção de Ações.",
      tickerLimit: "Limite de tickers atingido ({count}).",
    },
    validationErrors: {
      resultsNotList: "Os resultados não são uma lista.",
      qualityRowMalformed: "Uma linha do resultado de Qualidade está malformada.",
      qualityErrorHasSuccess: "Uma linha de erro de Qualidade contém dados de sucesso.",
      qualityDisplayMalformed: "Um campo exibido do resultado de Qualidade está malformado.",
      qualityEtfDenomination:
        "Uma linha de Qualidade de ETF contém evidência de denominação contábil.",
      qualityCrossCurrency:
        "Uma linha de Qualidade contém métricas contábeis entre moedas diferentes.",
      qualityScoreMalformed: "Uma pontuação do resultado de Qualidade está malformada.",
      qualityFiiRatioMalformed: "Uma razão de avaliação de FII em Qualidade está malformada.",
      valuationRequestUndervaluedThreshold:
        "O campo “Subavaliada abaixo de” (undervalued_threshold) da solicitação de Avaliação é inválido; esperado um número finito maior que 0.",
      valuationRequestOvervaluedThreshold:
        "O campo “Sobreavaliada acima de” (overvalued_threshold) da solicitação de Avaliação é inválido; esperado um número finito menor que 2.",
      valuationRequestThresholdOrder:
        "Os limiares da solicitação de Avaliação são inválidos; “Subavaliada abaixo de” (undervalued_threshold) deve ser menor que “Sobreavaliada acima de” (overvalued_threshold).",
      valuationRequestScenariosEnabled:
        "O campo “Cenários habilitados” (scenarios_enabled) da solicitação de Avaliação é inválido; esperado verdadeiro ou falso.",
      valuationRequestProjectionYears:
        "O campo “Anos de projeção” (projection_years) da solicitação de Avaliação é inválido; esperado um inteiro de 1 a 50.",
      valuationRequestPerpetualGrowth:
        "O campo “Taxa de crescimento perpétuo” (perpetual_growth_rate) da solicitação de Avaliação é inválido; esperado um decimal entre -0,05 e 0,10.",
      valuationRequestBrazilGrowth:
        "O campo “Taxa de crescimento do Brasil” (br_growth_rate) da solicitação de Avaliação é inválido; esperado um decimal entre -0,05 e 0,20.",
      valuationRowMalformed: "Uma linha do resultado de Avaliação está malformada.",
      valuationErrorHasSuccess: "Uma linha de erro de Avaliação contém dados de sucesso.",
      valuationModelInconsistent: "Uma linha de Avaliação tem modelo inconsistente.",
      valuationCrossCurrencyModel:
        "Uma linha de Avaliação contém entradas contábeis do modelo em moedas diferentes.",
      valuationEtfDenomination:
        "Uma linha de Avaliação de ETF contém evidência de denominação contábil.",
      valuationCrossCurrencyDiagnostics:
        "Uma linha de Avaliação contém diagnósticos contábeis em moedas diferentes.",
      etfIntrinsicData:
        "Uma linha de Avaliação de ETF contém dados proibidos de modelo intrínseco.",
      valuationInputsMissing: "Faltam entradas obrigatórias do modelo em uma linha de Avaliação.",
      valuationDiscountInconsistent:
        "Uma linha de Avaliação tem taxa de desconto incompatível com a evidência de mercado.",
      valuationSignalInvalid: "Uma linha de Avaliação tem sinal inválido.",
      valuationUnavailableInconsistent:
        "Uma linha de Avaliação tem dados indisponíveis inconsistentes.",
      valuationRatioInconsistent:
        "Uma linha de Avaliação tem dados inconsistentes de preço/valor justo.",
      valuationSignalInconsistent:
        "Uma linha de Avaliação tem sinal incompatível com os limiares da solicitação.",
      valuationScenariosDisabled:
        "Uma linha de Avaliação contém cenários desativados pela solicitação.",
      valuationScenarioRange: "Uma linha de Avaliação tem faixa de cenários invertida.",
      valuationPublishedInputs:
        "Uma linha {model} é incompatível com as entradas publicadas do modelo.",
      valuationScenarioIncomplete: "Uma linha de Avaliação tem um cenário {scenario} incompleto.",
      valuationScenarioMissing: "Uma linha de Avaliação omite o cenário {scenario} esperado.",
      valuationScenarioInconsistent:
        "Uma linha de Avaliação tem um cenário {scenario} inconsistente.",
      bearScenario: "baixista",
      bullScenario: "altista",
      valuationPeHistory: "Uma linha de Avaliação tem histórico de P/L malformado.",
      noQualityResult: "Não há resultado salvo de Qualidade.",
      qualityRunIncomplete: "A execução salva de Qualidade está incompleta.",
      qualityMetaObject: "O campo salvo de Qualidade “meta” deve ser um objeto.",
      qualityMetaTotal: "O campo salvo de Qualidade “meta.total” deve ser um inteiro não negativo.",
      qualityMetaCacheHits:
        "O campo salvo de Qualidade “meta.cache_hits” deve ser um inteiro não negativo.",
      qualityMetaComputed:
        "O campo salvo de Qualidade “meta.computed” deve ser um inteiro não negativo.",
      qualityMetaCounters:
        "Os contadores salvos de Qualidade devem satisfazer “meta.cache_hits + meta.computed = meta.total”.",
      qualityMetaRowCount:
        "O campo salvo de Qualidade “meta.total” deve ser igual ao número de linhas do resultado.",
      qualityRequestKey:
        "O campo salvo de Qualidade “_request_key” deve corresponder a “_request_payload”.",
      qualitySelectionPayload:
        "O campo salvo de Qualidade “_selection_payload” deve ser um objeto.",
      qualitySelectionKey:
        "O campo salvo de Qualidade “_selection_key” deve corresponder a “_selection_payload”.",
      qualitySelectionRequestBinding:
        "Os campos salvos de Qualidade “_selection_payload” e “_request_payload” devem concordar sobre tickers, provedor e períodos de análise.",
      qualityRequestedCohort:
        "O campo salvo de Qualidade “_request_payload.tickers” deve corresponder à ordem das linhas do resultado e à identidade do provedor.",
      qualityRequestId:
        "O campo salvo de Qualidade “request_id” deve corresponder a “request_provenance.request_id”.",
      qualityRequestProvenance:
        "O campo salvo de Qualidade “request_provenance” deve conter a identidade completa da solicitação de screening.",
      qualityUniverseProvenance:
        "O campo salvo de Qualidade “universe_provenance” deve corresponder à evidência do universo selecionado.",
      qualityFiiMarketData:
        "O campo salvo de Qualidade “fii_market_data” deve corresponder à coorte de FIIs e às entradas solicitadas.",
      qualityCachedAt:
        "Todo campo salvo de Qualidade “results[].cached_at” deve ser um timestamp válido e não futuro.",
      noValuationResult: "Não há resultado salvo de Avaliação.",
      valuationMarketData:
        "O campo salvo de Avaliação “market_data” deve satisfazer o contrato de proveniência do seu status.",
      valuationMarketRetrievalOrder:
        "Todo campo salvo de Avaliação “market_data.provenance.*.retrieved_at” deve ser igual ou posterior ao seu horário de aquisição “source_fetched_at”.",
      valuationSourceFetchedAt:
        "O campo salvo de Avaliação “source_fetched_at” deve ser um timestamp válido e não futuro.",
      valuationOldestSourceFetchedAt:
        "O campo salvo de Avaliação “source_fetched_at” deve ser igual ao timestamp mais antigo das fontes que definem o resultado.",
      valuationRequestKey:
        "O campo salvo de Avaliação “_request_key” deve corresponder a “_request_payload”.",
      valuationRequestedCohort:
        "O campo salvo de Avaliação “_request_payload.tickers” deve corresponder à ordem das linhas do resultado e à identidade do provedor.",
      valuationRequestId:
        "O campo salvo de Avaliação “request_id” deve corresponder a “request_provenance.request_id”.",
      valuationRequestProvenance:
        "O campo salvo de Avaliação “request_provenance” deve conter a identidade completa da solicitação de Avaliação.",
    },
    fiiMarket: {
      usRiskFree: "Livre de Risco EUA",
      usRiskFreeSub: "Treasury 10 anos",
      usRiskFreeInfo: "Yield observado do Treasury de 10 anos usado no custo de capital do FII.",
      usErp: "ERP EUA",
      usErpSub: "Damodaran",
      usErpInfo: "Prêmio de risco implícito observado dos EUA usado no custo de capital do FII.",
      brCrp: "CRP Brasil",
      brCrpSub: "Damodaran",
      brCrpInfo:
        "Prêmio de risco-país do Brasil da coluna Country Risk Premium identificada de Damodaran.",
      selic: "Referência SELIC",
      selicSub: "BCB, somente exibição",
      selicInfo:
        "Taxa-alvo SELIC observada, exibida apenas como contexto. Não é entrada do custo de capital do FII exibido.",
      growth: "Crescimento",
      growthSub: "Premissa Meridian",
      growthInfo:
        "Premissa configurada de crescimento perpétuo nominal em BRL usada no valor terminal do modelo H de FII.",
      beta: "Override de beta",
      betaSub: "Override da requisição",
      betaInfo:
        "Override explícito de beta do lote. Execuções automáticas usam o beta observado do provedor em cada linha.",
      coe: "Override de CoE",
      coeSub: "US Rf + β×ERP + CRP",
      coeInfo:
        "O custo de capital do lote só aparece aqui quando seu beta foi sobrescrito. O CoE automático por ticker aparece em cada linha de FII.",
    },
  },

  qualityContent: {
    runQualityScreen: "FILTRAR QUALIDADE",
    typeTabs: {
      stocks: "Ações",
      financials: "Financeiras",
      reits: "REITs",
      fiis: "FIIs",
      etfs: "ETFs",
    },
    pillars: {
      quality: "Qualidade",
      value: "Valor",
      growth: "Crescimento",
      momentum: "Momento",
    },
    pillarInfo: {
      quality:
        "Classifica dentro do tipo de ativo ativo pelo F-SMA, do maior para o menor. O F-SMA é a média aritmética de exatamente o número configurado de F-Scores de janelas anuais completas; um horizonte incompleto fica indisponível. #Qual 1 é o melhor.",
      value:
        "Classifica dentro do tipo de ativo ativo por Preço / Valor Justo (P/FV) da Avaliação, do menor para o maior. P/L e PEG são apenas diagnósticos e não entram na classificação. É necessário um resultado de Avaliação compatível com o provedor e a requisição. #Val 1 é o melhor.",
      momentum:
        "Classifica dentro do tipo de ativo ativo pelo momento de preço, do maior para o menor. Momento de preço = 100 × inclinação × R² de uma regressão log-linear sobre exatamente 12 × Períodos de Análise preços ajustados mensais completos e consecutivos. Um horizonte incompleto fica indisponível. #Mom 1 é o melhor.",
      growth:
        "Classifica dentro do tipo de ativo ativo pelo momento de lucros, do maior para o menor. Ações e financeiras usam LPA; REITs usam a proxy explícita de lucro líquido mais D&A por ação. A pontuação = 100 × inclinação × R² de uma regressão log-linear sobre exatamente Períodos de Análise observações anuais alinhadas. Um horizonte incompleto fica indisponível. #Grow 1 é o melhor.",
    },
    rankBy: "ORDENAR POR:",
    rankExplain: "Posição",
    positions: "posições (1 = melhor)",
    noPillars:
      "Nenhum pilar de classificação selecionado. Habilite pelo menos um para calcular a classificação.",
    valueRequiresValuation:
      "Não há resultado compatível de Avaliação em cache. Você pode ativar Valor, mas os rankings compostos afetados ficam indisponíveis até executar a Avaliação.",
    valueMissingHint:
      "Valor está ativo sem evidência P/FV compatível; os rankings compostos afetados ficam indisponíveis até executar a Avaliação.",
    rankFormula: "soma reclassificada de",
    avgDy: "DY Médio",
    avgDyInfo: "Dividend Yield médio (12M) dos FIIs.",
    avgPvp: "P/VP Médio",
    avgPvpInfo:
      "Média de Preço / Valor Patrimonial. Abaixo de 1,0 = negociando abaixo do valor patrimonial.",
    avgFSma: "F-SMA Médio",
    avgFSmaInfo: "Média do F-Score SMA dos ativos filtrados (mostra estabilidade de qualidade).",
    highQuality: "Alta Qualidade",
    highQualityInfo: "Quantidade com F-Score >= 75% do máximo.",
    coverage: "{n}/{total} linhas",
    total: "Total",
    totalInfo: "Total de tickers nesta categoria.",
    allFScores: "Todos os F-Scores",
    highFScore: "Alto (≥75%)",
    midFScore: "Médio (45-74%)",
    lowFScore: "Fraco (<45%)",
    fScoreFilterInfo:
      "Mostra apenas as linhas de uma faixa de F-Score. A faixa é o F-Score como percentual da pontuação máxima do tipo de ativo. As linhas com erro continuam visíveis.",
    watchlist: "★ Acompanhamento",
    showAll: "☆ Todos",
    allSignals: "Todos os Sinais",
    undervalued: "Subvalorizado",
    fair: "Justo",
    overvalued: "Sobrevalorizado",
    showAllVal: "☆ Mostrar Todos",
    undervaluedLabel: "subvalorizado",
    overvaluedLabel: "sobrevalorizado",
    oneTickerHadErrors: "1 ticker teve erro",
    manyTickersHadErrors: "{n} tickers tiveram erros",
  },

  valuationContent: {
    title: "AVALIAÇÃO FUNDAMENTALISTA",
    signalFilterInfo:
      "Mostra apenas as linhas com um sinal de avaliação. Os limites de P/FV em Configurações definem o sinal. As linhas com erro continuam visíveis.",
    runValuation: "EXECUTAR AVALIAÇÃO",
    typeTabs: {
      stocks: "Ações",
      financials: "Financeiras",
      reits: "REITs",
      fiis: "FIIs",
      etfs: "ETFs",
      errors: "Erros",
    },
    usRiskFree: "Livre de Risco EUA",
    usRiskFreeSub: "Treasury 10 anos",
    usRiskFreeInfo: "Yield do Treasury de 10 anos dos EUA, usado como taxa livre de risco no CAPM.",
    usErp: "ERP EUA",
    usErpSub: "Damodaran",
    usErpInfo: "Prêmio de risco implícito de ações dos EUA das estimativas mensais de Damodaran.",
    brCountryRisk: "Risco-País BR",
    brCountryRiskSub: "Damodaran",
    brCountryRiskInfo:
      "Prêmio de risco-país do Brasil da coluna Country Risk Premium de Damodaran. É uma entrada independente do CAPM e nunca um substituto da SELIC.",
    brRiskFree: "Livre de Risco BR",
    brRiskFreeSub: "SELIC (BCB)",
    brRiskFreeInfo:
      "Taxa-alvo SELIC do Banco Central do Brasil. Exibida para refer\u00EAncia; a f\u00F3rmula ativa do CoE \u00E9 a aditiva de Damodaran (US Rf + \u03B2\u00D7ERP + CRP), em que SELIC n\u00E3o \u00E9 usada como taxa livre de risco.",
    summary: "Resumo",
    summaryUnderFairOver: "sub/justo/sobre",
    peHistoryTooltip: {
      title: "Faixa histórica de P/L fiscal",
      current: "Atual",
      quartiles: "p25 / mediana / p75",
      sample: "Amostra",
      fiscalYear: "ano fiscal",
      fiscalYears: "anos fiscais",
      detailsFor: "Detalhes do histórico de P/L para {ticker}",
    },
    signals: {
      undervalued: "Subvalorizado",
      fair: "Justo",
      overvalued: "Sobrevalorizado",
      "n/a": "Indisponível",
    },
    models: {
      "": "Nenhum",
      auto: "Automático",
      fcfe: "FCFE",
      ddm: "DDM",
      excess_return: "Retorno Excedente",
      none: "Nenhum",
    },
  },

  rolling: {
    title: "AN\u00c1LISE DE JANELAS M\u00d3VEIS",
    titleInfo:
      "Estat\u00edsticas em janelas m\u00f3veis. Revela mudan\u00e7as de regime que as estat\u00edsticas vital\u00edcias escondem \u2014 ex: um Sharpe vital\u00edcio plano pode mascarar a queda de 2008\u201310 seguida da alta dos anos 2010. Cada linha mostra um tamanho de janela.",
    windowLabel: "Janela de {years} ano(s) ({months} meses)",
    sharpe: "Sharpe",
    sharpeInfo:
      "Sharpe m\u00f3vel \u2014 retorno excedente / volatilidade anualizado dentro da janela. Linha de refer\u00eancia em 0.",
    realCagr: "CAGR real",
    realCagrInfo:
      "CAGR real m\u00f3vel \u2014 crescimento anualizado ajustado pela infla\u00e7\u00e3o dentro da janela.",
    maxDrawdown: "Queda m\u00e1x.",
    maxDrawdownInfo:
      "Queda m\u00e1xima m\u00f3vel \u2014 maior queda pico-a-vale dentro da janela.",
  },

  wealthChart: {
    title: "VALOR DO PORTFÓLIO (real, ajustado pela inflação)",
    description:
      "Faixas de percentis do valor real do portfólio e histórias simuladas em poder de compra ajustado pelo {inflationIndex} ao longo do horizonte exibido. Use as setas esquerda e direita para inspecionar os pontos do gráfico. Os valores equivalentes estão na tabela do portfólio.",
    descriptionWithoutSamplePaths:
      "Faixas de percentis do valor real do portfólio em poder de compra ajustado pelo {inflationIndex} ao longo do horizonte exibido. Histórias simuladas alternativas não estão disponíveis neste resultado restaurado. Use as setas esquerda e direita para inspecionar os pontos do gráfico. Os valores equivalentes estão na tabela do portfólio.",
    legend: {
      alternateHistories: "Histórias alternativas",
      bestObserved: "Melhor observado",
      p5_95: "Percentil 5–95",
      p10_90: "Percentil 10–90",
      p25_75: "Percentil 25–75",
      median: "Mediana",
      worstObserved: "Pior observado",
    },
    tooltipMedian: "Mediana",
    tooltip90: "Percentil 90",
    tooltip10: "Percentil 10",
    tooltipBest: "Melhor observado",
    tooltipWorst: "Pior observado",
    survivalTitle: "PROBABILIDADE DE SOBREVIVÊNCIA — % simulações com patrimônio > 0",
    survivalPct: "% Sobrevivência",
    survivalDescription:
      "Percentual de simulações com patrimônio positivo em cada mês. Use as setas esquerda e direita para inspecionar os pontos do gráfico. Os valores equivalentes estão na tabela do portfólio.",
  },

  apiKeyModal: {
    title: "Chave da API Sharadar",
    configuredViaEnv: "variável de ambiente",
    configuredViaSaved: "arquivo salvo",
    configuredViaDeveloper: "o comando de início de desenvolvedor do plug-in",
    configuredPrefix: "Chave configurada via",
    updateKey: "ATUALIZAR CHAVE",
    enterKey: "INSERIR CHAVE DA API",
    placeholder: "Insira sua chave da API Sharadar",
    show: "MOSTRAR",
    hide: "OCULTAR",
    validating: "VALIDANDO...",
    saveKey: "SALVAR CHAVE",
    removing: "REMOVENDO...",
    removeKey: "REMOVER CHAVE",
    saved: "Chave da API validada e salva.",
    removed: "Chave da API removida.",
    pluginNotInstalled: "O plug-in Sharadar não está instalado.",
    keyRejected: "A Sharadar rejeitou esta chave de API.",
    keyInvalidOrExpired: "Esta chave de API é inválida ou expirou.",
    noSubscriptionData: "Esta chave de API não tem acesso aos dados de assinatura da Sharadar.",
    credentialFromEnvironment:
      "A chave vem da variável de ambiente SHARADAR_API_KEY. Altere-a lá e reinicie o servidor.",
    requestFailed: "A solicitação da chave de API falhou. Tente novamente.",
    getKey: "Obter uma chave de API",
    envHint:
      "A chave está definida via variável de ambiente. Para alterá-la, atualize SHARADAR_API_KEY no seu ambiente e reinicie o servidor.",
    unconfirmedHint:
      "O plug-in está instalado, mas não está confirmado. Feche o Meridian e execute este comando em um terminal:",
    developerHint:
      "O plug-in roda a partir de uma entrada de URL de desenvolvedor. O comando de início fornece a chave, então você não pode alterar a chave aqui.",
  },

  dataDirModal: {
    title: "Diretório de Dados",
    pathLabel: "CAMINHO DO DIRETÓRIO",
    pathInfo:
      "A pasta onde o Meridian guarda os dados de preços, os caches e as configurações salvas. Uma alteração não move os arquivos existentes e só vale depois que o Meridian reiniciar.",
    placeholder: "/caminho/para/dados",
    apply: "APLICAR",
    applying: "APLICANDO...",
    saved: "Configuração do diretório de dados salva.",
    savedRestartRequired:
      "Configuração do diretório de dados salva. Reinicie o Meridian para ativá-la.",
    restartRequired: "Diretório de dados salvo. Reinicie o Meridian antes de continuar.",
    restartNow: "REINICIAR MERIDIAN",
    restartDescription:
      "O Meridian precisa reiniciar antes de usar o novo diretório de dados. Nenhum dado ativo é lido ou gravado entre diretórios diferentes.",
    restartBrowserDescription:
      "Reinicie o backend do Meridian e recarregue esta página. O aplicativo permanece bloqueado até que o novo diretório esteja ativo.",
    restartMarkerFailed:
      "Não foi possível registrar a transição de reinício com segurança. O diretório de dados não foi alterado.",
    restartFailed:
      "Não foi possível reiniciar o Meridian. Feche e reabra o aplicativo manualmente.",
    changeBlockedDirty:
      "Salve ou redefina todas as alterações não salvas de Orçamento e Patrimônio antes de mudar o diretório de dados.",
    changeBlockedSync:
      "Aguarde a sincronização das configurações terminar antes de mudar o diretório de dados.",
    source: "Origem",
    sourceEnv: "variável de ambiente (DATA_DIR)",
    sourceRc: "arquivo de configuração (~/.meridian.json)",
    sourceDefault: "padrão (./data)",
    browse: "PROCURAR",
    browsing: "ABRINDO...",
    envHint:
      "O caminho é definido pela variável de ambiente DATA_DIR. Para alterá-lo, atualize a variável e reinicie o servidor.",
    description:
      "Todos os dados (CSVs de preços, caches, configurações) são armazenados neste diretório. Alterar não moverá arquivos existentes e só terá efeito após reiniciar o Meridian.",
    loading: "Carregando...",
  },

  configSync: {
    hydrating: "Carregando configuração salva...",
    hydrationFailed: "A configuração salva não pôde ser carregada com segurança.",
    retryHydration: "TENTAR CARREGAR NOVAMENTE",
    pending: "SALVAMENTO PENDENTE",
    saving: "SALVANDO...",
    saved: "SALVO",
    error: "FALHA NA SINCRONIZAÇÃO",
    conflict: "CONFLITO AO SALVAR",
    conflictMessage:
      "{count} configuração(ões) local(is) na fila diferem dos dados salvos. Nada será gravado até você escolher qual cópia manter.",
    corruptQueueMessage:
      "A fila de salvamento local está danificada, portanto os dados salvos não podem substituir este dispositivo automaticamente. Escolha qual cópia manter.",
    namespaceLoadError:
      "Não foi possível verificar o espaço de dados salvos. Recarregue o Meridian antes de editar.",
    keepLocal: "MANTER LOCAL",
    keepLocalHelp:
      "Gravar as alterações locais na fila deste dispositivo no diretório de dados salvo.",
    useSaved: "USAR DADOS SALVOS",
    useSavedHelp:
      "Descartar as cópias locais na fila e carregar as configurações salvas atualmente.",
    remoteChangesMessage: "Alterações mais recentes de outro dispositivo",
    reload: "Recarregar",
    reloadDiscardMessage: "Recarregar descartará as alterações não salvas.",
    cancelReload: "Cancelar",
    discardAndReload: "Descartar e recarregar",
    dismiss: "Dispensar",
  },

  statsTable: {
    cagr: "CAGR (TWR)",
    realCagr: "CAGR Real",
    stdDev: "Desvio Padrão",
    sharpe: "Sharpe",
    sortino: "Sortino",
    maxDrawdown: "Queda Máxima",
    ddPeriod: "Período da Queda",
    bestYear: "Melhor Ano",
    worstYear: "Pior Ano",
    calmar: "Calmar",
    totalReturn: "Retorno Total",
    xirr: "XIRR (MWR)",
    netContributions: "Aportes Líquidos",
  },

  info: {
    initialWealth: "Montante inicial no mês 0 em valores de hoje.",
    startWeights: "Alocação pré-aposentadoria. Deve somar 100%.",
    endWeights: "Alocação pós-aposentadoria pela trajetória de transição. Deve somar 100%.",
    glideYears:
      "Anos antes da aposentadoria para transição do portfólio inicial ao final. 0 = troca instantânea.",
    simulationYears:
      "Total de anos a simular. Executa além da janela de exibição para calcular estatísticas completas de sobrevivência.",
    displayYears:
      "Anos exibidos no gráfico. Pode ser menor que a simulação total para focar a visualização.",
    monthlyContribution:
      "Valor nominal adicionado mensalmente durante acumulação. Poder de compra erode com inflação \u2014 como na realidade.",
    savingsStart: "Ano (a partir de agora) em que aportes começam. 0 = imediatamente.",
    retirementStart: "Ano (a partir de agora) em que resgates começam e aportes param.",
    withdrawalMethod:
      "Como resgates mensais são calculados.\n\u2022 Fixo real: poder de compra constante\n\u2022 % do portfólio: varia com valor do portfólio (regra dos 4%)",
    monthlyWithdrawal:
      "Resgate mensal em valores de hoje. Corrigido automaticamente pela inflação para manter poder de compra real.",
    withdrawalRate:
      "% anual do portfólio atual resgatado, dividido por 12 mensalmente. 4% = regra clássica FIRE.",
    capitalGains:
      "Imposto sobre ganhos realizados em resgates. DE: 26,375% (25% + Soli). EUA longo prazo: 15%.",
    dividendTax:
      "Imposto sobre dividendos, aplicado como custo durante acumulação (tributados antes do reinvestimento). DE: 26,375%. EUA: 15%.",
    divYield:
      "Rendimento anual de dividendos do portfólio. Modela custo tributário das distribuições. 0% para ETFs de acumulação (IWDA, VWCE).",
    gainFraction:
      "% de ganho tributável de cada resgate (vs. custo). FIFO após 20+ anos de composição \u2248 85\u201390%.",
    nSims:
      "Caminhos Monte Carlo. 2.000 para mediana e intervalo interquartil estáveis. 5.000+ para caudas estáveis. Cada +1.000 \u2248 1\u20132s extra.",
    seed: "Semente opcional de reprodutibilidade entre 0 e 4.294.967.295. Em branco usa nova amostragem aleatória; a mesma semente, dados e configurações reproduzem os mesmos caminhos.",
    blockMin:
      "Menor bloco histórico amostrado. Menor = mais aleatoriedade, menos autocorrelação preservada.",
    blockMax:
      "Maior bloco histórico amostrado. Maior = mais correlação serial preservada. Intervalo variável evita artefatos.",
    orderCost:
      "Taxa anual fixa de rebalanceamento (corretora ou gestão automatizada). Aplicada nos meses 12, 24, 36, etc.",
    orderCostPct:
      "% anual do portfólio inteiro deduzido a cada rebalanceamento anual pela diferença de compra e venda e pelo deslizamento. Um custo de 0,1% por operação sobre giro anual de 10\u201320% equivale a cerca de 0,01\u20130,02% do portfólio.",
    medianFinal:
      "Valor P50 do portfólio ao final da exibição, em valores de hoje. Metade das simulações termina acima, metade abaixo.",
    ruinRate:
      "% de simulações que atingiram {zero} na aposentadoria. Meta: <5% conservador, <10% moderado.",
    p10Final:
      "Percentil 10 \u2014 apenas 10% das simulações terminam pior. Use como teste de estresse do seu plano.",
    p90Final:
      "Percentil 90 \u2014 apenas 10% das simulações terminam melhor. A surpresa positiva; não planeje com base nisso.",
    survivalRetire30:
      "% de simulações que nunca atingiram ruína desde a aposentadoria até aposentadoria+30 anos. Um caminho recuperado continua em ruína nesta métrica cumulativa.",
    vulnerability:
      "Probabilidade do patrimônio real (ajustado pela inflação) cinco anos após a aposentadoria ficar abaixo do patrimônio real na entrada da aposentadoria. Se o resultado terminar antes, a pontuação usa o último mês suportado e é identificada como limitada. Mede diretamente o risco de sequência de retornos na janela de perigo da aposentadoria antecipada. Referência: Kitces (2008).",
    fireMonthlyExpenses:
      "Despesas mensais em valores de hoje. Usado para calcular Número FI (despesas \u00d7 12 \u00d7 múltiplo FI) e razão de cobertura.",
    fireMultiple:
      "Anos de despesas que o portfólio deve cobrir. 25\u00d7 = TSR 4% (clássico). 30\u00d7 = TSR 3,3% (conservador, para horizontes de 40+ anos).",
    fireYieldMode:
      "Premissa de yield para renda passiva.\n\u2022 Portfólio: yield da aba Impostos\n\u2022 FII: 9%\n\u2022 REIT: 4%\n\u2022 Custom: qualquer taxa",
    fireCustomYield: "Yield anual bruto para cálculos de renda passiva.",
    fireAllocation:
      "% do portfólio alocado para geração de renda. 100% = portfólio inteiro. Valores menores modelam divisão crescimento/renda.",
    fireRent:
      "Aluguel mensal. Usado na análise alugar-vs-comprar para modelar como eliminar aluguel afeta a linha do tempo FIRE.",
    fireMortgageRate: "Taxa de juros anual do financiamento para comparação alugar-vs-comprar.",
    fireMortgageTerm: "Duração do financiamento em anos.",
    fireDownPayment:
      "Entrada como % do preço do imóvel. Reduz patrimônio investível no momento da compra.",
    firePurchaseYear:
      "Anos a partir de agora para comprar. Determina patrimônio acumulado antes da entrada.",
    fireFIRatio:
      "Portfólio / Número FI. 100% = financeiramente independente. Acima de 100% = excedente além das necessidades.",
    fireExpenseCoverage:
      "% das despesas cobertas apenas por dividendos. Em 100%+ você vive de dividendos sem vender ativos.",
    fireTargetExpenseCoverage:
      "Sua meta de conforto para cobertura por renda passiva. 1,0× cobre as despesas mensais atuais; 1,5× adiciona uma margem de 50%. A projeção informa os anos otimista, mediano e pessimista de alcance.",
    firePassiveIncome:
      "Renda mensal de dividendos no rendimento selecionado, sem vender ativos. Baseado em rendimento \u2014 simulação modela resgates separadamente.",
    passiveIncomeProjection:
      "Renda passiva TE\u00d3RICA em poder de compra ajustado pelo {inflationIndex}: valor do portf\u00f3lio \u00d7 aloca\u00e7\u00e3o% \u00d7 taxa de rendimento \u00f7 12. N\u00c3O s\u00e3o dividendos reais \u2014 \u00e9 o que voc\u00ea receberia SE seu portf\u00f3lio gerasse renda na taxa configurada. O valor do portf\u00f3lio vem da simula\u00e7\u00e3o Monte Carlo (que inclui saques, arrasto fiscal e retornos). Ap\u00f3s a aposentadoria, o portf\u00f3lio diminui com os saques, ent\u00e3o a renda passiva tamb\u00e9m cai. O ponto de cruzamento FI (\u00e9 onde a mediana cruza a linha de despesas) \u00e9 quando o rendimento te\u00f3rico cobre seu estilo de vida. Faixa = P25\u2013P75, tracejado = P10/P90.",
    portfolioSnapshot:
      "Valor do portfólio em anos-chave por percentil. Todos os valores usam o poder de compra de hoje, deflacionado pelo {inflationIndex}. \u2605 = ano de aposentadoria.",
    incomeSnapshotInfo:
      "Renda passiva mensal em anos-chave em poder de compra ajustado pelo {inflationIndex}, baseada em valor do portfólio \u00d7 rendimento \u00d7 alocação. Cobertura = renda mediana \u00f7 despesas mensais.",
    milestoneAnalysis:
      "Probabilidade de atingir metas de portfólio e retirada no horizonte da simulação. Baseado em todos os caminhos simulados. As tabelas informam quantas metas com probabilidade igual ou inferior a 1% foram intencionalmente ocultas.",
    fireFIMultiple:
      "Anos de despesas que o portfólio deve cobrir. 25\u00d7 = TSR 4%. 30\u00d7 = TSR 3,3% (conservador).",
    fireYieldModeLabel:
      "Premissa de rendimento para projeções de renda passiva. Portfólio = rendimento da aba Impostos; FII/REIT = médias de mercado; Personalizado = qualquer taxa.",
    fireComparisonYieldModes:
      "As sobreposições opcionais usam o mesmo valor de portfólio simulado e a mesma alocação de renda em cada rendimento selecionado. Elas comparam premissas; não combinam alocações de capital.",
    milestonesCustom:
      "Marcos customizados para rastrear junto com Portfólio Atual e Número FI. Metas adicionadas são avaliadas após a simulação; metas com probabilidade igual ou inferior a 1% são contadas em um aviso em vez de exibidas como linhas.",

    reBaseCurrency:
      "Moeda base para a análise. Todos os valores monetários são convertidos para esta moeda antes do cálculo. Resultados são exibidos nesta moeda. Escolha a moeda da economia onde você irá viver/se aposentar.",
    reInitialEquity:
      "Valor inicial do portfólio para a análise alugar vs comprar. Este é seu patrimônio líquido investível \u2014 o dinheiro que cresceria no mercado se você alugar, ou parcialmente usado para a entrada se comprar.",
    rePropertyPrice:
      "Preço de compra do imóvel. Não inclui custos de fechamento (esses são adicionados separadamente).",
    reCountryPreset:
      "Carregar valores típicos para tipo de financiamento, custos de fechamento, custos recorrentes e tratamento fiscal. Todos os campos permanecem editáveis após carregar um preset.",
    reAppreciationMode:
      "Como o valor do imóvel muda ao longo do tempo.\n\u2022 Atrelado à inflação: valorização real = 0% (achado de longo prazo de Shiller para imóveis).\n\u2022 Taxa fixa: especifique uma taxa anual de valorização real acima da inflação.",
    reFixedAppreciation:
      "Taxa anual de valorização real acima da inflação. 0% = imóvel acompanha apenas a inflação. 2% = imóvel valoriza 2% acima da inflação ao ano.",
    reInflationRate:
      "Taxa anual de inflação assumida. Afeta a valorização do imóvel (se atrelado à inflação), reajuste do aluguel e cálculos de retorno real.",
    reTransferTax:
      "Imposto de transmissão na compra. BR: ITBI 2\u20133%. DE: Grunderwerbsteuer 3,5\u20136,5%. US: varia por estado, tipicamente 0,5\u20132%.",
    reNotary:
      "Custos de cartório e registro. BR: ~1% (Escritura + Registro). DE: ~1,5% (Notar + Grundbuch). US: ~0,5%.",
    reBroker:
      "Comissão do corretor de imóveis paga pelo comprador. BR: normalmente 0%, porque o vendedor paga o corretor; o contrato só transfere a comissão ao comprador por cláusula expressa (STJ Tema 938). DE: ~3,57% (lado comprador). US: 2\u20133%.",
    rePropertyTax:
      "IPTU anual como % do valor do imóvel. BR: ~1%. DE: ~0,2% (Grundsteuer). US: ~1,2% (varia por estado).",
    reInsurance:
      "Seguro anual do imóvel. BR: ~R$300. DE: Geb\u00e4udeversicherung ~\u20ac600. US: ~$1.200.",
    reMaintenance:
      "Reserva anual de manutenção como % do valor do imóvel. Regra geral: 1% ao ano. Cobre reparos, reformas e substituição de componentes.",
    reHoa:
      "Taxa de condomínio mensal. BR: R$400\u2013800/mês. DE: Hausgeld \u20ac200\u2013800/mês (apartamentos). US: varia, $0 para casas.",
    reMonthlyRent:
      "Aluguel mensal atual que você paga (ou pagaria). Este é o custo que você evita ao comprar.",
    reRentGrowth:
      "Taxa anual de reajuste do aluguel. Tipicamente 2\u20133% em mercados estáveis, 4\u20135% em áreas urbanas de alta demanda.",
    reMortgageType:
      "Método de amortização.\n\u2022 Anuidade: parcela fixa (padrão EUA).\n\u2022 Annuit\u00e4t alemão: taxa + Tilgung % determina a parcela.\n\u2022 SAC: amortização constante, parcela decrescente (Brasil).\n\u2022 Tabela Price: parcela fixa (Brasil, igual à Anuidade).",
    reMortgageRate:
      "Taxa anual de juros do financiamento. Presets por país tentam buscar taxas atuais de mercado.",
    reTerm:
      "Prazo do financiamento em anos. BR: até 30 anos. DE: tipicamente 10\u201315 anos fixos (Zinsbindung). US: 15 ou 30 anos.",
    reDownPayment:
      "Entrada como % do preço de compra. Típico: 20%. Maior = menos dívida + parcelas menores, mas mais capital imobilizado.",
    reTilgung:
      "Taxa de amortização inicial (Annuit\u00e4tendarlehen alemão). Parcela = principal \u00d7 (taxa + Tilgung). Maior = quitação mais rápida. Típico: 2\u20133%.",
    reSondertilgung:
      "Amortização extra anual (Sondertilgung). A maioria dos contratos alemães permite 5\u201310% do empréstimo original por ano sem multa. Reduz drasticamente os juros totais.",
    reHoldingYears:
      "Horizonte da análise em anos. Afeta o equilíbrio, os custos de venda finais e a regra alemã de dez anos para imóvel de investimento usada neste modelo de planejamento de 2025.",
    reInvestmentReturn:
      "Retorno anual esperado do capital investido (custo de oportunidade). Usado no cenário alugar+investir. Padrão: CAGR do portfólio da simulação.",
    reUsage:
      "Principal = residência própria (comparação alugar-vs-comprar; aluguel mensal é o que você pagaria). Investimento = comprar para alugar (aluguel mensal é a renda BRUTA recebida; alternativa é investir o equivalente da entrada em ações).",
    reVacancyRate:
      "Fração esperada de meses sem renda de aluguel. 5–10% típico para residencial. Maior em mercados voláteis ou aluguéis de curto prazo.",
    rePropertyMgmt:
      "% do aluguel bruto pago a um administrador. 0% se autogerido. 8–12% típico para residencial. Maior para temporada.",
    reRentalIncomeTax:
      "Alíquota marginal de IR aplicada ao aluguel líquido. Brasil: progressivo até 27,5% (Carnê-Leão). Alemanha: tipicamente 30–45% (alíquota marginal pessoal). 0 para modelar bruto.",
    reRentalDeductible:
      "Fração fixa do aluguel bruto tratada como despesa dedutível (despesas dedutíveis / Werbungskosten), aproximando as deduções itemizadas reais. 15–25% típico para residencial.",
    reUsePortfolioCagr:
      "Usar o CAGR histórico do seu portfólio configurado como premissa de retorno. Abordagem mais personalizada.",
    reCapGains:
      "Sua alíquota marginal de imposto de renda alemão para uma venda tributável de imóvel de investimento em até dez anos. O modelo não aplica uma alíquota fixa informada pelo usuário às vendas brasileiras.",
    reHoldingExemption:
      "O modelo de planejamento de 2025 trata a regra alemã de dez anos para imóvel de investimento e as isenções legais brasileiras suportadas conforme os fatos informados. Não pretende cobrir todos os casos de declaração.",
    reInterestDeductible:
      "Se os juros do financiamento são dedutíveis do IR. US: sim (residência principal, até $750K). BR/DE: não para residência principal.",
    reSellingCost: "Comissão e custos de fechamento na venda do imóvel. BR: ~6%. DE: ~2%. US: ~5%.",
    reBreakEvenYear:
      "Ano em que o patrimônio líquido de comprar supera o de alugar pela primeira vez. Menor = comprar vence antes. 'Nunca' = alugar é sempre melhor.",
    reBuyAdvantage:
      "Diferença final de patrimônio: cenário compra menos cenário aluguel. Positivo = comprar gerou mais riqueza. Negativo = alugar + investir venceu.",
  },

  optInfo: {
    initialAmount: "Valor inicial do portfólio investido no início do período histórico.",
    rebalance:
      "Cronograma de rebalanceamento. Anual = a cada 12 meses. Trimestral = a cada 3 meses (acelerador de calendário de Daryanani 2008). Por Faixa usa desvio absoluto por ativo sem alavancagem e desvio relativo de exposição bruta / patrimônio com alavancagem. Nenhum = comprar e manter.",
    startYear:
      "Primeiro ano de dados. Em branco = auto-detectar data comum mais antiga entre tickers.",
    endYear: "Último ano de dados. Em branco = usar todos os disponíveis.",
    riskFreeRate:
      "Taxa livre de risco anual para o índice de Sharpe e o objetivo de Sharpe máximo, na denominação do resultado. Use a taxa de um título público de curto prazo (Sharpe 1994). O Meridian guarda um valor para USD e outro para EUR. Sem alavancagem, o otimizador também o usa como taxa do caixa. O Sortino usa meta de 0% e ignora este valor.",
    cashflowMode: "Se deve adicionar aportes mensais durante o teste retroativo.",
    cashflowAmount: "Aporte mensal fixo. Se ajustado pela inflação, cresce com IPCA anualmente.",
    cashflowInflate: "Aportes crescem com IPCA anualmente para manter poder de compra real.",
    compareSpy: "Adicionar referência S&P 500 (100% SPY) aos gráficos e estatísticas.",
    compareEqual:
      "Adicionar referência com pesos iguais (mesmos tickers, alocação igual) aos gráficos e estatísticas.",
    objective:
      "Meta de otimização.\n\u2022 Máx Sharpe: melhor retorno ajustado ao risco (volatilidade total)\n\u2022 Máx Sortino: apenas risco de queda\n\u2022 Critério de Kelly: maximiza crescimento logarítmico E[log(1+r)] \u2014 encontra alavancagem ótima naturalmente\n\u2022 Min CVaR: minimiza Expected Shortfall \u2014 perda m\u00e9dia na pior fra\u00e7\u00e3o \u03B1 dos meses (Rockafellar & Uryasev 2000). Aloca\u00e7\u00f5es atentas \u00e0 cauda.\n\u2022 HRP: paridade de risco (robusta, determinística). Inclinação \u03BA opcional adiciona sinal de retorno.",
    cvarAlpha:
      "Probabilidade de cauda para o Valor em Risco Condicional (CVaR). \u03B1=5% otimiza a perda m\u00e9dia nos piores 5% dos meses \u2014 medida coerente de risco (Artzner et al. 1999) que, ao contr\u00e1rio da volatilidade, penaliza risco assim\u00e9trico de queda forte. \u03B1 menor = foco em cauda mais extrema (exige hist\u00f3rico maior). Faixa 1\u201320%.",
    blViews:
      "Black-Litterman permite expressar vis\u00f5es de investimento e fazer o otimizador respeit\u00e1-las. Cada vis\u00e3o: escolha um ativo (ou dois para relativa), informe retorno esperado e confian\u00e7a (0\u2013100%). A distribuição a posteriori bayesiana combina suas vis\u00f5es com a distribuição a priori de equil\u00edbrio (\u03C0 = \u03B4\u03A3w_market), puxando \u03BC mais forte em dire\u00e7\u00e3o a vis\u00f5es com maior confian\u00e7a. A aplicação por bootstrap leva a influência das visões aos cenários conjuntos factíveis da alocação. Fonte: He & Litterman (1999), Idzorek (2005).",
    blTau:
      "Escalar de incerteza da distribuição a priori \u03C4. Padr\u00e3o 0,025\u20130,05; He & Litterman sugerem \u03C4 \u2248 1/T onde T \u00e9 o tamanho da amostra. \u03C4 maior = menos peso na distribuição a priori de equil\u00edbrio, mais nas vis\u00f5es.",
    blRiskAversion:
      "Coeficiente de avers\u00e3o ao risco \u03B4 em \u03C0 = \u03B4\u03A3w_market. \u03B4 maior \u2192 retornos impl\u00edcitos mais conservadores. T\u00edpico \u03B4 \u2248 2,5 para o mercado global de a\u00e7\u00f5es (Black & Litterman 1992).",
    nBootstrap:
      "Reamostras bootstrap para o otimizador. Mais = pesos mais estáveis porém mais lento. O padrão é 2.000.",
    blockMin: "Menor bloco contíguo histórico no bootstrap. Preserva correlação serial.",
    blockMax: "Maior bloco. Preserva mais da estrutura de regime original do mercado.",
    constraints:
      "Limites finais mín/máx por ativo. No modo alavancado, o máximo padrão de 100% significa sem limite até Alavancagem Máxima; qualquer máximo explícito acima de 100% continua sendo um limite final obrigatório.",
    groups:
      "Defina classes de ativos e alvos exatos por grupo. Orçamento positivo fixa o peso total final do grupo em qualquer objetivo; 0 aloca automaticamente a exposição restante.",
    groupBudget:
      "Alocação final exata deste grupo. 0 = alocação automática da exposição restante. Com alavancagem, um alvo exato pode exceder 100% até a Alavancagem Máxima; HRP e MVO o preservam como peso final absoluto.",
    projectionYears:
      "Anos para projetar via Monte Carlo. 0 = desabilitado. Mostra cone de patrimônio com pesos recomendados.",
    nProjections:
      "Caminhos Monte Carlo para projeção. 2.000 para mediana/IQR estáveis. 5.000+ para caudas estáveis.",
    monteCarlo:
      "Bootstrap de milhares de histórias alternativas junto ao teste retroativo real, mostrando cone de patrimônio com resultados possíveis.",
    nMcSimulations:
      "Histórias alternativas via bootstrap. Mais = bandas de percentis mais estáveis.",
    mcSimulationYears:
      "Duração de cada simulação Monte Carlo. 30 anos = padrão FIRE para teste de estresse.",
    mcConfig:
      "Configurações compartilhadas Monte Carlo.\n\nBloco Mín/Máx: tamanhos de blocos contíguos \u2014 preserva correlação serial.\n\nAmostras Bootstrap: reamostras para robustez do otimizador.\n\nProjeção: cone de patrimônio futuro.",
    returnTilt:
      "Se o HRP considera retornos esperados.\n\n\u03BA=0: alocação pura por risco (mais robusto).\n\u03BA>0: inclina para retornos maiores mas adiciona ruído de estimação.\n\nO encolhimento de Bayes-Stein estabiliza as estimativas; cenários bootstrap completos e observados mostram a sensibilidade conjunta da alocação.",
    hrpKappa:
      "Força da inclinação de retorno.\n\n\u2022 0 = Paridade de risco pura (mais robusto)\n\u2022 0,5 = Inclinação leve\n\u2022 1,0 = Moderada (início recomendado)\n\u2022 2,0+ = Forte (perseguição de retorno)\n\nVariação material entre os cenários bootstrap conjuntos e factíveis com \u03BA>0 indica inclinação instável \u2014 reduza \u03BA.",
    leverage:
      "Alavancagem de margem permite peso total acima de 100% via empréstimo. Rastreia patrimônio e dívida dinamicamente com chamadas de margem.",
    maxLeverage:
      "Alocação total máxima. IB Reg-T permite 200% (2\u00D7) para ETFs líquidos. 150% recomendado \u2014 margem de segurança antes da chamada de margem de manutenção de 25%.",
    borrowRate:
      "Juros anuais sobre a dívida efetivamente em aberto. O valor inicial salvo de 3,5% é ilustrativo, não uma cotação ao vivo; use 'Usar taxa atual' para aplicar a referência da denominação mais o acréscimo da corretora.",
    maintenanceMargin:
      "Relação patrimônio/bruto abaixo da qual uma chamada de margem é acionada. 25% é o mínimo da FINRA Rule 4210(c) para posições compradas em ações.",
    marginCallAction:
      "O que acontece na chamada de margem.\n\u2022 Desalavancar total: pagar toda a dívida e seguir em 1\u00D7\n\u2022 Parcial: reduzir para o menor entre 2\u00D7 e a alavancagem-alvo, vendendo proporcionalmente",
    rebalanceSpread:
      "Diferença de compra e venda e deslizamento unilaterais aplicados ao giro executado, incluindo compras iniciais, rebalanceamentos, aportes, vendas para pagar juros e liquidações forçadas. Impostos e impacto de mercado não são modelados.",
    transactionCostFixed:
      "Tarifa fixa cobrada por cada compra ou venda de ativo executada de pelo menos uma unidade monetária mínima da denominação. Informe a tarifa diretamente na denominação selecionada. Compras iniciais são cobradas; não há tarifa terminal porque o modelo não liquida no fim.",
    rebalanceThreshold:
      "Gatilho do limite. Sem alavancagem: maior desvio absoluto do peso por ativo. Com alavancagem: desvio relativo de exposição bruta / patrimônio. Apenas ativo quando Rebalanceamento = Limite. O padrão de 5 pontos segue Jaconetti, Kinniry e Zilbering (Vanguard, 2010).",
    intraMonthProxy:
      "Estima a pior queda intra-mês para detectar violações de margem entre fins de mês. Base empírica: dados diários do S&P 500 de 1990–2024, com razão mediana vale/fim de mês de aproximadamente 1,5× em meses com perdas superiores a 5%.",
    intraMonthMultiplier:
      "Multiplicador aplicado ao retorno mensal para estimar vale intra-mês. Maior = detecção mais conservadora.",
    rateStress:
      "Executar três cenários: taxa base, +200bps, +400bps. Mostra como aumentos de taxa afetam retornos alavancados.",
    constraintRow:
      "Uma linha por ativo. MÍN e MÁX são os limites do peso final, em percentual. MÍN em branco = 0%. MÁX em branco = 100%. GRUPO coloca o ativo em um grupo de ativos.",
    groupRow:
      "Uma linha por grupo de ativos. Um ativo escolhe o grupo pelo NOME. ORÇAMENTO é o peso final exato do grupo, em percentual. ORÇAMENTO em branco aloca o peso restante automaticamente.",
    enableMonteCarlo:
      "Quando ativado, o teste retroativo também executa históricos alternativos Monte Carlo por bootstrap e mostra a faixa de resultados possíveis ao lado do histórico real. As configurações abaixo passam a valer.",
    enableLeverage:
      "Quando ativado, o peso total pode passar de 100% com dinheiro emprestado. Você precisa aceitar os riscos antes. As configurações de alavancagem abaixo passam a valer.",
  },

  resultInfo: {
    cagr: "Retorno anualizado ponderado pelo tempo. Exclui o efeito do momento dos aportes.",
    realCagr: "CAGR após a inflação \u2014 crescimento do poder de compra.",
    stdDev: "Volatilidade anualizada. Menor significa retornos mais estáveis.",
    sharpe: "(Retorno \u2212 taxa livre de risco) / volatilidade. Maior é melhor.",
    sortino: "Retorno / volatilidade de queda. Maior é melhor.",
    maxDD: "Maior perda do pico ao vale.",
    transactionCosts:
      "Total dos custos de negociação modelados cobrados nesta simulação: diferença de compra e venda e deslizamento mais tarifas fixas por ordem. Impostos e impacto de mercado não são modelados.",
    calmar: "CAGR / |Queda Máxima|",
    ddPeriod: "Primeiro e último mês da queda máxima, do pico ao ponto mais baixo.",
    totalReturn:
      "TWR acumulado no período completo (produto encadeado dos retornos mensais de mercado). Não anualizado.",
    xirr: "Retorno ponderado pelo dinheiro (MWR, convenção XIRR do Excel). TIR anualizada dos seus fluxos de caixa reais: aporte inicial + contribuições + saldo final. Difere do TWR quando o momento dos aportes importa \u2014 mede a SUA experiência, enquanto TWR mede a estratégia.",
    netContributions:
      "Soma dos aportes mensais durante o teste retroativo. O teste retroativo da Estratégia não modela retiradas atualmente.",
    bestYear: "Ano-calendário com o maior retorno total.",
    worstYear: "Ano-calendário com o menor retorno total.",
    expectedReturn: "Retorno anualizado estimado para a alocação recomendada.",
    expectedRisk: "Volatilidade anualizada estimada para a alocação recomendada.",
    optCvar: "Perda mensal média na pior cauda de retornos.",
    optVar: "Limiar de retorno mensal da pior cauda.",
    allocationBar:
      "Barra sólida = peso recomendado.\nFaixa sombreada = intervalo de confiança P10\u2013P90.\nEstreita = robusta, ampla = sensível ao regime.",
    allocationJointScenarios:
      "Barra sólida = peso recomendado. Os marcadores são os pesos deste ativo em três portfólios bootstrap observados e completos, selecionados nos escores PC1 baixo, mediano e alto. Cada portfólio completo respeita as restrições; os marcadores são cenários conjuntos, não limites de confiança por ativo.",
  },

  valuationInfo: {
    perpetualGrowth:
      "Taxa terminal de crescimento do DCF. Crescimento sustentável de longo prazo após projeção. Padrão: 2% (\u2248 PIB EUA).",
    projectionYears:
      "Anos de projeção explícita de FCFE antes do valor terminal. 5 é padrão. Maior = mais risco de estimativa de crescimento.",
    brGrowthRate:
      "Taxa nominal BRL de crescimento para DDM de FIIs. Deve ser nominal para casar com o CoE nominal (aditiva de Damodaran: US Rf + \u03B2\u00D7ERP + CRP). Padr\u00E3o 5% \u2248 2% real + 3% IPCA. Taxa real com CoE nominal subvalorizar\u00E1 severamente FIIs.",
    undervaluedBelow:
      "Limiar P/FV para sinal de subvalorizado. 0,85 = preço deve estar \u226515% abaixo do valor justo.",
    overvaluedAbove:
      "Limiar P/FV para sinal de sobrevalorizado. 1,15 = preço está \u226515% acima do valor justo.",
    price: "Preço de mercado atual da sessão mais recente.",
    fairValue:
      "Valor intrínseco estimado. Ações: FCFE DCF de dois estágios. FIIs: DDM de modelo H.",
    fairValueBear:
      "Justo valor no cen\u00e1rio pessimista. Perturba\u00e7\u00e3o baseada em regras a partir do base: crescimento menos 25% do seu valor absoluto, CoE mais 5% do seu valor absoluto e horizonte relativo \u00e0 taxa terminal que prolonga o crescimento abaixo dela ou antecipa a converg\u00eancia do crescimento acima dela. Damodaran \u201cIncerteza de Avaliação\u201d expressa a sensibilidade aos tr\u00eas insumos do DCF mais incertos. Retorna \u2014 quando o cen\u00e1rio pessimista \u00e9 indefinido (ex.: CoE pessimista \u2264 crescimento perp\u00e9tuo).",
    fairValueBull:
      "Justo valor no cen\u00e1rio otimista. Perturba\u00e7\u00e3o baseada em regras a partir do base: crescimento mais 25% do seu valor absoluto, CoE menos 5% do seu valor absoluto e horizonte relativo \u00e0 taxa terminal que antecipa a converg\u00eancia do crescimento abaixo dela ou prolonga o crescimento acima dela. Retorna \u2014 quando o cen\u00e1rio otimista \u00e9 indefinido.",
    fvRange:
      "Banda de Justo Valor pessimista / otimista em torno do base. A largura indica a robustez do DCF aos seus insumos \u2014 banda estreita = avaliação robusta, banda larga = altamente sens\u00edvel (pequenas mudan\u00e7as nos insumos viram o valor).",
    signal:
      "Sinal de avalia\u00e7\u00e3o pela raz\u00e3o Pre\u00e7o / Valor Justo. Abaixo do limiar = subvalorizado, acima = sobrevalorizado. Limiares configur\u00e1veis em Configura\u00e7\u00f5es.",
    peRatio:
      "Preço / LPA fiscal anual mais recente do mesmo período contábil. Menor pode indicar subvalorização, mas varia por setor.",
    peHistory:
      "P/L atual comparado a até cinco observações fiscais anuais obtidas de uma consulta de preços de seis anos. Cada LPA histórico é associado ao último fechamento de mercado na data exata do fim do período fiscal ou antes dela, em até sete dias corridos. O percentil mostra onde o valor atual está na faixa observada. Damodaran Cap. 18 — múltiplos sofrem reversão à média; uma ação barata contra o próprio histórico pode estar barata contra si mesma mesmo se não estiver barata contra o mercado. Use o botão de informação para ver a faixa completa p25 / mediana / p75.",
    pegRatio:
      "P/L dividido pelo CAGR de lucros. Abaixo de 1,0 sugere crescimento não totalmente precificado.",
    divYield:
      "Rendimento de dividendos na base de observação do provedor: distribuições de caixa móveis no yfinance ou o agregado DPS do último ano fiscal completo no Sharadar. Para FIIs, é a principal métrica de renda.",
    summary:
      "Contagem Subvalorizado / Justo / Sobrevalorizado baseada nos limiares P/FV em Configurações.",
    modelOverride:
      "Auto detecta modelo pelo ticker (FII \u2192 DDM, senão \u2192 FCFE). Sobrescreva para forçar modelo específico.",
    impliedCoe:
      "Taxa de desconto que o mercado precifica. Compare com CoE do CAPM: menor = mercado vê menos risco, maior = mais.",
    impliedCapYears:
      "Quantos anos de crescimento acima da média o preço atual implica. <5 anos = conservador, >15 anos = agressivo.",
    roic: "NOPAT / Capital Investido. Imune à distorção de recompras ao contrário do ROE. Usado quando ROE não é confiável.",
  },

  qualityInfo: {
    price:
      "Último preço de mercado do provedor de dados selecionado, na moeda nativa do ativo. O Meridian não converte esse valor.",
    fScore:
      "F-Score estendido de Piotroski. Não-financeiras: 18 critérios. Financeiras: 9 (ROE). O F-Score de REITs/FIIs fica indisponível porque faltam os ajustes completos de FFO da Nareit.",
    fScoreSMA:
      "Média do F-Score em múltiplos períodos anuais. Maior = qualidade consistente. Sharadar fornece 10+ anos vs yfinance \u22484 anos.",
    epsMomentum:
      "100 \u00d7 inclinação \u00d7 R\u00b2 de regressão log-linear no LPA anual. Positivo = lucros acelerando. R\u00b2 maior = tendência mais confiável.",
    priceMomentum:
      "100 \u00d7 inclinação \u00d7 R\u00b2 de regressão log-linear em preços mensais. Captura força e consistência da tendência.",
    peRatio:
      "Preço / LPA dos últimos 12 meses. Menor pode sinalizar subvalorização dentro do setor. Negativo = prejuízo.",
    pegRatio:
      "P/L / crescimento do LPA entre anos consecutivos. PEG < 1 pode sinalizar subvalorização; fica indisponível sem o ano fiscal anterior.",
    ffoMomentum:
      "100 \u00d7 inclinação \u00d7 R\u00b2 de regressão log-linear na proxy explícita por cota de lucro líquido mais D&A total. Isto não é FFO da Nareit.",
    rankQuality:
      "Ranking por F-SMA dentro do grupo. Maior F-SMA = posição 1. Requer pilar Qualidade habilitado.",
    rankValue:
      "Ranking por Preço/Valor Justo dentro do grupo. Menor P/FV = mais subvalorizado = posição 1. Usa o P/FV da aba Avaliação; linhas sem resultado de DCF (ou com valor justo n\u00e3o positivo) s\u00e3o ignoradas.",
    rankGrowth:
      "Ranking por momento de LPA ou, para REITs, da proxy explicitamente nomeada NI+D&A dentro do grupo. Maior = posição 1. Requer pilar Crescimento habilitado.",
    rankMomentum:
      "Ranking por momento de preço dentro do grupo. Maior = posição 1. Requer pilar Momento habilitado.",
    rank: "Classificação combinada dos pilares habilitados. Soma das posições reclassificada para posição 1 = melhor no geral.",
    valorPatrimonial:
      "Valor patrimonial por cota (VP). P/VP abaixo de 1,0 = negociando abaixo do valor patrimonial.",
    roe: "Lucro Líquido / Patrimônio. Mede eficiência do uso de capital próprio.",
    roic: "NOPAT / (Patrimônio + Dívida \u2212 Caixa). Imune à distorção de recompras. Padrão-ouro de eficiência de capital.",
    debtToEquity: "Dívida Total / Patrimônio. <0,5 = conservador, >2,0 = agressivo.",
    currentRatio:
      "Ativo Circulante / Passivo Circulante. >1,5 = saudável, <1,0 = potencial estresse de caixa.",
    revenueGrowth:
      "Crescimento da receita contra o ano fiscal anterior consecutivo. Consistente acima da inflação sugere vantagem competitiva.",
    grossMargin:
      "Lucro Bruto / Receita. Maior = poder de precificação ou eficiência. Tendência importa mais.",
    operatingMargin: "Lucro Operacional / Receita. Margens em expansão são sinal de qualidade.",
    bulkImport:
      "Importar constituintes de índice para análise. Tickers NÃO são adicionados à lista de acompanhamento \u2014 favorite nos resultados para adicionar.",
    stale:
      "Dados em cache com mais de 7 dias. Clique em atualizar para renovar com últimos dados financeiros.",
  },

  methodology: {
    eurInvestor: {
      title: "Modo de Denominação do Investidor em EUR",
      description:
        "Modela a experiência não protegida, denominada em EUR, dos instrumentos selecionados listados em USD. Não determina se um instrumento pode ser distribuído a um investidor específico e não substitui um fundo dos EUA por um fundo UCITS. A distribuição de produtos de investimento empacotados ao varejo da UE pode depender do Documento de Informação Fundamental exigido pelo PRIIPs; UCITS é uma estrutura separada para fundos de investimento coletivo elegíveis.",
      bullets: [
        "Os retornos são convertidos para EUR a cada mês usando a última observação diária do FRED DEXUSEU no mês, alinhada aos preços de fim de mês. Antes de 1999, o histórico reconstruído usa a média mensal do EXGEUS para o Marco Alemão e a conversão oficial de 1,95583, uma mudança explícita de convenção de amostragem. Um USD mais forte amplifica seu retorno em EUR; um USD mais fraco o reduz — exatamente o que um detentor da zona do euro vivencia.",
        "A inflação é trocada do CPI americano para o HICP da zona do euro, de modo que os retornos 'reais' refletem o poder de compra da zona do euro, não dos EUA.",
        "O universo do portfólio não muda — você continua configurando SPY/TLT/GLD/EFA/etc. e usa o longo histórico deles. O Modo Investidor em EUR transforma a denominação dos retornos e da inflação; não substitui fundos.",
        "Cada artefato de preços registra, em um manifesto vinculado ao hash, a moeda de cotação informada pelo provedor. A Estratégia atualmente calcula apenas com séries explicitamente confirmadas como cotadas em USD: o modo USD preserva esses retornos em USD, enquanto o Modo Investidor em EUR aplica a sobreposição USD-EUR. Metadados de moeda ausentes, legados, inválidos ou não USD falham de forma fechada antes do cálculo. A Exploração em EUR também exige que cada ticker selecionado passe pela validação de aquisição antes do filtro de histórico; a Exploração em USD ainda pode informar tickers indisponíveis como removidos.",
        "A janela histórica é truncada a partir de janeiro de 1996, limitada pela cobertura do HICP da zona do euro; o resultado informa a janela efetivamente alinhada.",
        "Matemática: r_EUR[t] = (1 + r_USD[t]) × (1 + r_FX[t]) − 1, onde r_FX = variação percentual de EUR por USD. O selo EUR e os símbolos monetários em EUR identificam as unidades do resultado.",
      ],
    },
    retirement: [
      {
        title: "Simulação Monte Carlo",
        description:
          "Em vez de assumir um único retorno médio, Monte Carlo gera milhares de futuros possíveis amostrando aleatoriamente dados históricos reais do mercado. Cada simulação é uma história alternativa plausível que preserva o comportamento real do mercado.",
        bullets: [
          "2.000+ caminhos independentes simulam diferentes sequências de retornos",
          "Reamostragem circular em blocos preserva correlações mês a mês e agrupamento de volatilidade",
          "Sem suposições de curva normal — quedas reais, altas e caudas pesadas",
        ],
      },
      {
        title: "Lendo o Cone de Patrimônio",
        bullets: [
          "Mediana (P50): o resultado do meio — metade das simulações termina acima, metade abaixo",
          "Banda interna (P25–P75): faixa mais provável, 50% dos caminhos caem aqui",
          "Banda externa (P5–P95): quase todos os resultados, 90% dos caminhos",
          "Caminhos amostrais (linhas finas): futuros possíveis individuais para intuição",
          "Linha vertical marca o início da aposentadoria",
        ],
      },
      {
        title: "Métricas Principais",
        bullets: [
          "Taxa de Ruína: % das simulações em que o patrimônio zerou — a principal métrica de segurança",
          "Probabilidade de Marco: chance de atingir uma meta de patrimônio — mais acionável que percentis",
          "Sobrevivência em Aposent.+30a: referência FIRE para sustentabilidade de portfólio no longo prazo",
          "Os selos de renda passiva são os primeiros cruzamentos P90 otimista, P50 esperado e P10 pessimista; 'não alcançado' significa nenhum cruzamento no horizonte exibido. A linha azul ESPERADO marca o cruzamento P50 e APOSENT. marca o início das retiradas",
          "Vulnerabilidade: probabilidade do patrimônio real em Aposent.+5a ficar abaixo do patrimônio real na entrada da aposentadoria; se o resultado terminar antes, usa o horizonte limitado indicado. Quantifica risco de sequência de retornos (Kitces 2008). Aceitável: <25% (verde) é saudável, 25–50% (âmbar) sugere trajetória de transição mais conservadora, >50% (vermelho) revise alocação, taxa de poupança ou data de aposentadoria",
        ],
      },
      {
        title: "Método de Retirada",
        description:
          "Como o gasto na aposentadoria se ajusta (ou não) conforme o portfólio evolui. A escolha muda a taxa de ruína mais do que qualquer ajuste de impostos.",
        bullets: [
          "Real fixo — você gasta o mesmo poder de compra todo mês, ajustado pela inflação. Simples, previsível, mas cego a mercados ruins. Padrão se você tem renda de aposentadoria garantida",
          "% do portfólio — gasta uma % fixa do patrimônio atual a cada ano (a clássica regra dos 4%). Auto-corretiva (você gasta menos em quedas), mas a renda oscila bastante ano a ano",
          "Barreiras Guyton-Klinger — dinâmico. Comece com uma taxa inicial; corte o gasto quando o portfólio cair atrás, aumente quando estiver à frente. Melhor relação ruína-vs-gasto em estudos acadêmicos",
        ],
      },
      {
        title: "Parâmetros Guyton-Klinger",
        description:
          "Padrões são ajustados para aposentadoria precoce (horizontes de 50+ anos), mais apertados que os números originais de Guyton & Klinger (2006) calibrados para Trinity de 30 anos. Mexa apenas se entender cada regra.",
        bullets: [
          "Taxa inicial (padrão 3,5%) — taxa de retirada inicial. Âncora de todas as decisões de barreira. 3,5% é conservador para aposentadoria precoce; 4% é a taxa Trinity original (boa para planos de ~30 anos); 5% é agressivo",
          "Banda superior % (padrão 20) — se sua taxa atual subir 20% acima da inicial (portfólio caiu), a regra de preservação de capital dispara e você corta o gasto",
          "Banda inferior % (padrão 20) — se sua taxa atual cair 20% abaixo da inicial (portfólio cresceu mais que o gasto), a regra de prosperidade dispara e você aumenta o gasto",
          "Ajuste na ruptura (padrão 10%) — magnitude simétrica. O corte numa ruptura da banda superior e o aumento numa ruptura da banda inferior usam ambos esse %. Maior = reação mais forte (mais proteção em mercados ruins, recuperação mais rápida em bons); menor = gasto mais suave. O artigo original usou 10% para ambos — mantemos travados juntos porque valores assimétricos são difíceis de justificar e fáceis de usar mal",
          "Janela sem cortes (padrão 10 anos) — nos últimos N anos do plano, cortes de preservação de capital são ignorados. Mais apertado que os 15 anos do artigo porque aposentados precoces têm horizonte muito mais longo — você quer cortes disponíveis em mais partes do plano",
        ],
      },
      {
        title: "Comparando Cenários",
        description:
          "Salve qualquer simulação pela barra de ações, depois alterne para Comparar para sobrepor 2–4 planos e ver qual alcança FI primeiro.",
        bullets: [
          "Cada comparação reexecuta as configurações salvas com um limite de caminhos; planos sem semente explícita compartilham a mesma semente para reduzir ruído amostral",
          "Todas as linhas do gráfico e métricas comparativas vêm da mesma reexecução determinística, e cenários com denominações diferentes não podem ser misturados",
          "Inspecione métricas NA APOSENTADORIA (Número FI, Razão FI, Renda Passiva, Cobertura de Gastos) lado a lado",
          "Clique em ⤴ Carregar em qualquer linha salva para puxar aquela configuração de volta ao modo Gráfico",
        ],
      },
      {
        title: "Ressalvas",
        bullets: [
          "Retornos passados não garantem resultados futuros",
          "O modelo de impostos é simplificado (sem Vorabpauschale, sem compensação de prejuízos por venda com perda)",
          "Aportes são nominais (o poder de compra se erode com a inflação)",
          "Valores reais usam o CPI-U dos EUA no modo USD e o HICP da zona do euro no modo EUR; a base ativa aparece em cada resultado",
        ],
      },
    ],
    realEstate: [
      {
        title: "Aluguel vs Compra — Caminho Determinístico",
        description:
          "Constrói dois caminhos de patrimônio lado a lado durante o período de posse: COMPRA (entrada + custos de fechamento gastos agora, com patrimônio líquido crescendo conforme a hipoteca amortiza e o imóvel valoriza) vs ALUGUEL (a mesma entrada investida no portfólio, pagando aluguel de mercado). Execução determinística — não é Monte Carlo. As saídas respondem a uma pergunta: em que mês (se houver) comprar ultrapassa alugar?",
        bullets: [
          "Patrimônio = imóvel menos saldo devedor menos imposto diferido na venda",
          "O patrimônio do locatário cresce ao retorno de investimento configurado sobre a mesma entrada",
          "Ambos pagam a mesma saída de caixa mensal — só muda o que você está comprando com ela",
        ],
      },
      {
        title: "Tipos de Hipoteca",
        description:
          "Escolha o cronograma que combina com o produto do seu país. O motor trata cada um corretamente — sem atalhos.",
        bullets: [
          "Anuidade (EUA/genérico) — parcela fixa, juros decrescentes",
          "Annuitätendarleh\u00e9n (Alemanha) — taxa fixa por prazo + Sondertilgung; Restschuld refinancia automaticamente à taxa original ao fim do prazo fixo",
          "SAC (Brasil) — amortização constante; a parcela diminui ao longo do tempo conforme caem os juros sobre saldo devedor",
          "Tabela Price (Brasil) — matematicamente equivalente à anuidade",
        ],
      },
      {
        title: "Padrões por país",
        bullets: [
          "Alemanha (DE), modelo de 2025 — custos de aquisição e venda, regras de uso próprio e prazo do §23 EStG, alíquota marginal informada para vendas tributáveis de investimento e depreciação utilizada informada explicitamente",
          "Brasil (BR), ano-calendário 2025 — alíquotas progressivas sobre o ganho e declarações explícitas para a isenção de único imóvel até R$ 440.000 ou reinvestimento residencial em 180 dias",
          "São estimativas de planejamento baseadas nos fatos selecionados, não orientação para declaração nem afirmação de cobertura de todos os casos legais",
        ],
      },
      {
        title: "Como Ler o Resultado",
        bullets: [
          'Mês de equilíbrio — primeiro mês em que COMPRA ≥ ALUGUEL; "—" significa que comprar nunca ganha no período',
          "Sensibilidade (3×3×3) — ±1% valorização × ±1% taxa × ±1% retorno; o canto em que você está importa mais que o caso central",
          "Varredura de preço FIRE — varre preços de compra em todos os tipos de hipoteca + à vista, e acha o preço FI-ótimo",
          "Composição do patrimônio (compra) — empilha entrada / custos / parcela / valorização / amortização para você ver de onde vem o patrimônio do comprador",
        ],
      },
      {
        title: "Ressalvas",
        bullets: [
          "Determinístico — um único caminho de valorização, não um cone; use a sensibilidade para enquadrar cenários plausíveis",
          "Valorização imobiliária é convertida ao mês via ((1+r)^(1/12)−1); fórmulas hipotecárias usam a convenção de mercado taxa_anual/12",
          "Restschuld alemã refinancia à taxa original — a taxa daqui a 10 anos é desconhecível, então é uma premissa documentada, não um defeito",
          "Manutenção, vacância e renda de aluguel são conservadores",
        ],
      },
    ],
    optimize: [
      {
        title: "MVO Reamostrado de Michaud (Sharpe / Sortino)",
        description:
          "A Otimização Clássica de Média-Variância encontra o portfólio com a melhor relação risco-retorno, mas é sensível a erros de estimação. A reamostragem de Michaud gera centenas de histórias alternativas, otimiza cada uma e calcula a média dos vetores de peso para uma alocação mais robusta.",
        bullets: [
          "Sharpe: maximiza retorno por unidade de volatilidade total (alta + baixa)",
          "Sortino: maximiza retorno por unidade de volatilidade de queda apenas",
          "A média via bootstrap reduz a sensibilidade a qualquer período histórico individual",
          "Produz uma fronteira eficiente mostrando a troca entre risco e retorno",
          "Envelope de alocação de capital: tangência à taxa de aplicação → ponte da fronteira eficiente com investimento integral → tangência à taxa de empréstimo e raio de alavancagem. Taxas de aplicação e empréstimo iguais reduzem o envelope a uma reta; ele fica indisponível quando nenhum portfólio tem excesso de retorno positivo à taxa aplicável.",
        ],
      },
      {
        title: "Mín CVaR (Otimiza\u00e7\u00e3o de Risco de Cauda)",
        description:
          "Minimiza o Valor em Risco Condicional (CVaR) \u2014 a perda m\u00e9dia na pior fra\u00e7\u00e3o \u03B1 dos meses observados (Rockafellar & Uryasev 2000). Medida coerente de risco: subaditiva (diversifica\u00e7\u00e3o n\u00e3o pode piorar), e ao contr\u00e1rio da volatilidade captura severidade assim\u00e9trica de quedas fortes. \u00datil quando voc\u00ea se preocupa com *o qu\u00e3o ruins s\u00e3o os meses ruins*, n\u00e3o s\u00f3 com a frequ\u00eancia.",
        bullets: [
          "\u03B1 = 5% (padr\u00e3o): otimiza a m\u00e9dia dos piores 5% dos meses \u2014 padr\u00e3o GIPS / Basel III",
          "\u03B1 menor = foco em cauda mais extrema (precisa hist\u00f3rico maior para estimar com confian\u00e7a)",
          "Formula\u00e7\u00e3o emp\u00edrica \u2014 sem proxy gaussiano de VaR. Funciona para caudas pesadas e distribui\u00e7\u00f5es assim\u00e9tricas",
          "CVaR \u2265 VaR por constru\u00e7\u00e3o; ambos s\u00e3o reportados ao lado das estat\u00edsticas do otimizador independente do objetivo",
          "Diferente de Sortino: Sortino \u00e9 um *\u00edndice* (retorno por unidade de volatilidade de queda); CVaR \u00e9 um *n\u00edvel* (perda esperada de cauda em termos absolutos)",
        ],
      },
      {
        title: "Vis\u00f5es Black-Litterman",
        description:
          "Permite codificar vis\u00f5es de investimento e fazer o otimizador respeit\u00e1-las. A distribuição a posteriori bayesiana combina suas vis\u00f5es com a distribuição a priori de equil\u00edbrio \u03C0 = \u03B4\u03A3w_market (otimizado reverso a partir dos pesos de mercado), puxando \u03BC mais forte em dire\u00e7\u00e3o a vis\u00f5es com maior confian\u00e7a (He & Litterman 1999, Idzorek 2005).",
        bullets: [
          "Vis\u00e3o absoluta: \u201cAtivo X render\u00e1 Y%/ano\u201d \u2014 um ticker, retorno esperado, confian\u00e7a",
          "Vis\u00e3o relativa: \u201cA supera B em Y%\u201d \u2014 dois tickers, margem de desempenho superior, confian\u00e7a",
          "Confian\u00e7a \u2208 (0, 100%): 0 = sem vis\u00e3o (a distribuição a priori vence); 100 = convic\u00e7\u00e3o total (vis\u00e3o domina a combina\u00e7\u00e3o linear que cobre)",
          "Integra\u00e7\u00e3o por bootstrap \u2014 a estimativa m\u00e9dia de cada amostra de Michaud \u00e9 substitu\u00edda pela distribuição a posteriori BL, ent\u00e3o a influ\u00eancia das vis\u00f5es flui pela distribuição de alocações e seus cenários conjuntos factíveis na PC1",
          "Retornos da amostra s\u00e3o deslocados na m\u00e9dia por \u03BC_BL/12 \u2212 \u03BC\u0302_mensal para que objetivos n\u00e3o-MV (Sortino, Kelly, CVaR) tamb\u00e9m vejam retornos ajustados \u00e0s vis\u00f5es \u2014 n\u00e3o s\u00f3 Sharpe",
          "\u03C4 (incerteza da distribuição a priori) e \u03B4 (avers\u00e3o ao risco) ajust\u00e1veis; padr\u00f5es \u03C4 = 0,05, \u03B4 = 2,5 seguem He & Litterman",
          "Vis\u00f5es vazias \u2192 volta a usar estimativas hist\u00f3ricas (sem ajuste a posteriori)",
        ],
      },
      {
        title: "Paridade Hierárquica de Risco (HRP)",
        description:
          "HRP (Lopez de Prado, 2016) usa agrupamento hierárquico para agrupar ativos correlacionados e então aloca inversamente à variância de cada cluster. Determinístico: calculado uma vez sobre o histórico completo (sem necessidade de bootstrap). Suporta orçamentação de risco por classe de ativo e inclinação de retorno opcional.",
        bullets: [
          "Sem estimação de retorno → evita a maior fonte de erro de otimização",
          "Alocação determinística — mesmas entradas sempre produzem os mesmos pesos",
          "Inclinação de Retorno (κ > 0): inclina pesos de bisseção para clusters de maior retorno usando estimativas com encolhimento de Bayes-Stein. Bootstrap quantifica incerteza de estimação de retorno",
          "Grupos de ativos: atribua tickers a classes com alvos positivos exatos ou 0 para alocação automática do restante",
          "Alocação em dois níveis: HRP distribui entre grupos e depois dentro de cada grupo",
          "Com alavancagem, alvos exatos de grupo permanecem absolutos; alvos exaustivos fixam a exposição bruta e somente grupos automáticos absorvem a alavancagem residual",
          "Projeção futura: bootstrap de caminhos futuros com pesos fixos do HRP para teste de estresse da alocação",
        ],
      },
      {
        title: "Grupos de Ativos e Orçamentação de Risco",
        description:
          "Atribua tickers a classes de ativos e defina alvos de grupo sem ambiguidade. Orçamento positivo é o peso final exato do grupo em qualquer objetivo; zero delega a exposição restante ao otimizador selecionado.",
        bullets: [
          "Grupos: defina categorias como Ações, Renda Fixa, Alternativo",
          "Orçamento = 0 (auto): o objetivo selecionado aloca a exposição restante",
          "Orçamento > 0 (explícito): ex., 60% Ações / 30% Renda Fixa / 10% Alternativo",
          "Orçamentos positivos são impostos como restrições de igualdade em MVO e HRP",
          "No modo alavancado, orçamentos exatos podem exceder 100% até a Alavancagem Máxima; o máximo padrão de 100% é o sentinela sem limite, enquanto máximos explícitos acima de 100% continuam obrigatórios",
        ],
      },
      {
        title: "Avaliando Resultados",
        bullets: [
          "Dispersão P10–P90 estreita nos pesos = alocação robusta entre regimes de mercado",
          "Dispersão ampla = alocação é sensível a qual período é amostrado",
          "Compare Sharpe/Sortino do otimizador com referências (SPY, pesos iguais)",
          "Matriz de correlação: ativos altamente correlacionados adicionam custo, não diversificação",
          "Execute com diferentes períodos para testar sensibilidade a regimes",
        ],
      },
      {
        title: "Modo Alavancagem (quando ativado)",
        description:
          "Com Alavancagem habilitada, a projeção rastreia cada posição de ativo e a dívida em cada caminho. Retornos, juros, margem, giro e a política de rebalanceamento selecionada seguem a ordem contábil do teste retroativo histórico e são protegidos por testes de paridade entre motores.",
        bullets: [
          "Chamada de margem (LV1): quando patrimônio/exposição bruta < manutenção, o motor desalavanca totalmente ou vende proporcionalmente até o menor entre 2\u00D7 e a alavancagem-alvo configurada",
          "Rastreio dinâmico de alavancagem (LV2): razão exposição bruta / patrimônio por mês é gravada para cada simulação e agregada em p10/p50/p90/média/máx para o cone de desvio",
          "Rebalanceamento por faixa (LV5): em vez de anual, a dívida volta ao alvo sempre que a alavancagem realizada desviar mais que o percentual configurado",
          "Proxy intra-mês (LV6): meses ruins (>2% perda) extrapolam para ~1,5\u00D7 a perda do fim do mês para estimar o vale; a liquidação ocorre ali e as posições sobreviventes recebem a recuperação observada até o fechamento",
          "Estresse de taxa (LV4): reexecuta os mesmos caminhos bootstrap em base + 200bps + 400bps; números aleatórios comuns isolam o efeito da mudança de taxa",
        ],
      },
      {
        title: "Lendo a interface de alavancagem",
        bullets: [
          "Probabilidade de Chamada de Margem \u2014 fração das simulações que dispararam pelo menos uma chamada. Acima de 10% (âmbar) é alerta; acima de 50% (vermelho) significa repensar a configuração",
          "Chamadas Médias / Máx \u2014 contagem esperada por trajetória; máx mostra o pior caso",
          "Alavancagem Máxima Atingida \u2014 maior razão exposição bruta / patrimônio final no fim do mês em todas as trajetórias, após ações forçadas, aportes e rebalanceamentos programados; a série pré-ação separada preserva o diagnóstico dos gatilhos",
          "Cone de Desvio de Alavancagem \u2014 trajetória em banda p10/p90 da alavancagem realizada. A linha vermelha tracejada é o limite de chamada de margem (1/manutenção)",
          "Tabela de Estresse de Taxa \u2014 mesmo plano, três taxas. Veja se ruína ou probabilidade de chamada explode com taxas mais altas",
        ],
      },
    ],
    explore: [
      {
        title: "Clusterização Hierárquica",
        description:
          "Agrupa ETFs pela similaridade dos seus retornos ao longo do tempo. Ativos correlacionados ficam no mesmo cluster; ativos não correlacionados ficam em clusters diferentes. Isso revela a verdadeira estrutura de diversificação do seu universo de investimentos.",
        bullets: [
          "Distância de correlação: d = \u221A(0,5 \u00D7 (1 - \u03C1)) transforma correlações em uma métrica de distância",
          "A ligação selecionada (Ward, completo, média ou simples) determina como a distância entre clusters é atualizada em cada união",
          "O candidato da hierarquia no modo Auto é a maior curvatura positiva acima da corda entre os extremos da log-dispersão observada. Ele precisa permanecer a no máximo um corte de distância entre limites de busca aninhados predeterminados",
          "Históricos alternativos em blocos circulares recalculam a hierarquia completa de correlações. O modo Auto só seleciona o candidato quando o limite inferior exato unilateral de 95% para o suporte a no máximo um corte de distância supera 50%; mais amostras reduzem o erro Monte Carlo sem alterar essa regra",
        ],
      },
      {
        title: "Lendo o Dendrograma",
        bullets: [
          "Eixo de altura (esquerda): distância de correlação \u2014 junções baixas = ETFs mais correlacionados",
          "ETFs conectados em alturas baixas são quase substitutos (ex: SPY \u2194 IVV)",
          "ETFs conectados apenas no topo são não correlacionados \u2014 bons diversificadores",
          "Cores dos ramos indicam atribuições de clusters",
        ],
      },
      {
        title: "Escolhendo Ativos Não Correlacionados",
        bullets: [
          "Escolha um representante de cada cluster para máxima diversificação",
          "Pontuação de silhueta > 0,5 indica clusters bem separados",
          "Baixa correlação dentro do cluster significa que o cluster contém subtipos diversos",
        ],
      },
    ],
    backtest: [
      {
        title: "Teste Retroativo Histórico",
        description:
          "Reproduz sua alocação de portfólio contra dados históricos reais do mercado. Mostra exatamente como seu portfólio teria se saído durante quedas reais (2008, 2020) e recuperações.",
        bullets: [
          "Usa retornos totais (preço + dividendos) para medição precisa de desempenho",
          "Suporta rebalanceamento anual ou comprar e manter, com pesos que desviam livremente",
          "Retornos ajustados pela inflação mostram crescimento real do poder de compra",
        ],
      },
      {
        title: "Teste Retroativo Monte Carlo",
        description:
          "Em vez de reproduzir a única história real, faz reamostragem de milhares de histórias alternativas a partir dos mesmos dados de retorno. Mostra um cone de patrimônio com resultados possíveis — como sua alocação teria se saído em muitas sequências plausíveis.",
        bullets: [
          "Reamostragem circular em blocos preserva correlação serial e caudas pesadas",
          "Bandas de percentis mostram a faixa de resultados entre histórias alternativas",
          "Responde: 'Esse bom desempenho foi habilidade ou sorte?' e 'Quão robusta é essa alocação?'",
        ],
      },
      {
        title: "Ressalvas Importantes",
        bullets: [
          "Viés de sobrevivência: apenas tickers que existem hoje são testáveis",
          "Viés de antecipação: você escolheu esses tickers sabendo que tiveram bom desempenho",
          "Mudança de regime: correlações passadas e distribuições de retorno podem não persistir",
          "Um caminho histórico é apenas uma realização — Monte Carlo testa milhares",
        ],
      },
      {
        title: "TWR vs XIRR (quando há aportes)",
        description:
          "O GIPS 2020 distingue duas formas de medir retorno quando há entrada/saída de capital. O CAGR mostrado é o retorno ponderado pelo tempo (TWR: produto encadeado dos retornos mensais de mercado); quando há aportes mensais configurados, uma linha XIRR adicional aparece medindo o retorno ponderado pelo dinheiro (MWR) do seu fluxo de caixa real.",
        bullets: [
          "TWR (linha CAGR): isola o desempenho da estratégia \u2014 como a alocação se saiu, independente do momento dos aportes",
          "Linha XIRR: TIR anualizada de (aporte inicial + contribuições + saldo final), convenção Excel. Captura o prêmio/penalidade do momento dos aportes no seu cronograma específico",
          "Sharpe / Desvio Padrão / Sortino: calculados sobre retornos de mercado apenas \u2014 a taxa de aportes (contribuição / patrimônio) é decomposto para a volatilidade refletir a estratégia",
          "Quando aportes = 0, TWR e XIRR coincidem e a linha XIRR se oculta",
        ],
      },
      {
        title: "Modo Alavancagem (quando ativado)",
        description:
          "O teste retroativo reproduz sua alocação no histórico real com mecânica explícita de margem. O gráfico determinístico de Alavancagem no Fim do Mês mostra a alavancagem final realizada após aportes e rebalanceamentos programados, alinhada ao patrimônio da mesma data, além da linha de referência da chamada de margem. O resultado também preserva uma série separada de desvio antes da ação para diagnóstico dos gatilhos; as estatísticas resumidas informam a contagem total de chamadas e o valor nocional liquidado. Mesma paridade da Estratégia/Otimização desde 2026-04-28.",
        bullets: [
          "Chamada de margem (LV1): patrimônio/exposição bruta abaixo da manutenção dispara desalavancagem (total ou parcial) \u2014 mesmas opções da Otimização",
          "Alavancagem dinâmica (LV2): o gráfico visível usa a alavancagem final no fim do mês; o resultado mantém o desvio antes da ação separado para diagnóstico dos gatilhos",
          "Rebalanceamento anual ou por faixa (LV5): escolha o que se ajusta à estratégia; a faixa dispara apenas quando o desvio excede o percentual configurado",
          "Juros acumulados (LV2): rastreados sobre a dívida real em aberto, não fração estática \u2014 reportados na moeda de denominação do resultado e como custo anualizado",
          "Liquidação forçada: valor nocional total desalavancado em todos os eventos de chamada, na moeda de denominação do resultado",
          "Estresse de taxa (LV4): três cenários lado a lado em base / +200bps / +400bps para estressar o caminho histórico contra choques de taxa",
        ],
      },
      {
        title: "Lendo as estatísticas de alavancagem",
        bullets: [
          "Probabilidade de Chamada \u2014 na seção MC: fração de trajetórias que dispararam ao menos uma chamada",
          "Alavancagem Máxima Atingida \u2014 maior razão exposição bruta / patrimônio final no fim do mês, alinhada ao gráfico. Compare a 1/manutenção: com manutenção em 25%, o limite é 4,0\u00D7",
          "Custo anual de juros \u2014 juros acumulados divididos pelos anos e pelo patrimônio inicial. Subtraia do CAGR bruto para obter o retorno após custos",
          "Liquidação Forçada \u2014 valor nocional total desalavancado na moeda de denominação do resultado. Zero é saudável; valores altos indicam desalavancagem agregada substancial por chamadas de margem",
        ],
      },
    ],
    valuation: [
      {
        title: "FCFE DCF de Dois Estágios (Ações)",
        description:
          "Estima o valor intrínseco projetando o Fluxo de Caixa Livre para o Acionista (FCFE) com uma taxa de crescimento que desacelera linearmente da taxa calculada até o crescimento perpétuo. Usa ROIC (não ROE) para empresas com muitas recompras.",
        bullets: [
          "FCFE = Lucro Líquido + D&A − CapEx − ΔCapital de Giro + Emissão Líquida de Dívida",
          "Crescimento via ROIC (NOPAT / Capital Investido) quando ROE é distorcido por recompras",
          "Convergência de dois estágios: crescimento declina linearmente da taxa calculada até o perpétuo no período de projeção",
          "Inversões de Munger: crescimento implícito, custo de capital próprio implícito, período de vantagem competitiva implícito",
          "P/L e PEG para comparação relativa rápida",
        ],
      },
      {
        title: "DDM de modelo H (FIIs Brasileiros)",
        description:
          "Avalia Fundos de Investimento Imobiliário brasileiros usando o DDM de modelo H (Fuller & Hsia 1984) — um modelo de desconto de dividendos de dois estágios com crescimento linearmente decrescente. Degenera para o modelo de crescimento de Gordon quando o crescimento de dividendos é igual ao crescimento perpétuo.",
        bullets: [
          "PV = D₀×(1+g_l)/(r-g_l) + D₀×H×(g_s-g_l)/(r-g_l)",
          "Custo de capital pr\u00F3prio usa a aditiva de Damodaran: US Rf + \u03B2\u00D7ERP + CRP \u2014 risco-pa\u00EDs adicionado separadamente em vez de embutido na taxa livre de risco",
          "Razão P/PV: preço vs. valor justo — abaixo de 1,0 sugere subvalorização",
          "P/VP (Preço/Valor Patrimonial) como métrica secundária quando disponível",
        ],
      },
      {
        title: "Modelo de Retorno Excedente (Bancos e Financeiras)",
        description:
          "Avalia instituições financeiras usando o modelo de retorno excedente de Damodaran (Cap. 21). FCFE é inadequado para bancos porque depósitos são matéria-prima, não dívida. Em vez disso: Valor = Patrimônio Contábil + VP dos retornos excedentes futuros (ROE − CoE) sobre o patrimônio contábil.",
        bullets: [
          "Valor = BVE + VP dos retornos excedentes do período explícito; o retorno excedente terminal é zero por padrão",
          "ROE normalizado em até 4 anos (lucros bancários são cíclicos)",
          "ROE desacelera em direção ao CoE; sem diferencial sustentável obtido de fonte separada, o modelo não inventa retorno excedente perpétuo",
          "P/TBV (valor contábil tangível) como métrica de sanidade",
          "Apropriado para: bancos, seguradoras, financeiras diversificadas, mercado de capitais",
        ],
      },
      {
        title: "DDM para REITs dos EUA",
        description:
          "REITs devem distribuir 90%+ da renda tributável, tornando o DDM apropriado. Usa o mesmo modelo H dos FIIs mas com taxa livre de risco dos EUA. Lucro líquido mais D&A total aparece somente como proxy diagnóstica disponível no provedor; não é FFO da Nareit.",
        bullets: [
          "Mesmo DDM de modelo H dos FIIs: crescimento de Gordon + prêmio H opcional",
          "Custo de capital próprio: Rf EUA + β×ERP (não SELIC)",
          "NI+D&A por cota é rotulado explicitamente como proxy diagnóstica",
          "Preço/proxy não é comparável às faixas setoriais publicadas de P/FFO",
        ],
      },
      {
        title: "Interpretação do Sinal",
        bullets: [
          "Subvalorizado: P/FV < 0,85 — preço significativamente abaixo do valor justo estimado",
          "Justo: P/FV entre 0,85–1,15 — preço aproximadamente acompanha os fundamentos",
          "Sobrevalorizado: P/FV > 1,15 — preço significativamente acima do valor justo estimado",
          "Avisos sinalizam problemas de qualidade de dados ou limitações do modelo (ex.: FCFE negativo, setor financeiro)",
        ],
      },
      {
        title: "DCF Multi-Cen\u00e1rio (Pessimista / Base / Otimista)",
        description:
          "Abordagem de Damodaran \u201cIncerteza de Avaliação\u201d. Uma estimativa pontual esconde a sensibilidade do modelo aos insumos que n\u00e3o conseguimos cravar. A coluna Pessimista / Otimista expressa a banda perturbando os tr\u00eas insumos do DCF mais incertos.",
        bullets: [
          "Crescimento: \u00b125% da taxa-base em valor absoluto (ex.: 10% \u2192 7,5% pessimista / 12,5% otimista; \u221210% \u2192 \u221212,5% pessimista / \u22127,5% otimista)",
          "Custo de capital: \u00b15% (CoE menor no otimista, maior no pessimista)",
          "Horizonte de converg\u00eancia: crescimento acima da taxa terminal converge antes no pessimista e depois no otimista; abaixo da taxa terminal, a dire\u00e7\u00e3o se inverte \u2014 varia\u00e7\u00e3o de 25%, arredondada, piso de 1 ano",
          "Pessimista / Otimista \u2014 indica que o cen\u00e1rio n\u00e3o tem valor v\u00e1lido (ex: CoE pessimista \u2264 crescimento perp\u00e9tuo)",
          "A largura da banda sinaliza robustez: estreita = avaliação robusta, larga = altamente sens\u00edvel aos insumos",
          "Mesmas regras aplicadas ao DCF FCFE (a\u00e7\u00f5es) e ao DDM de modelo H (FIIs/REITs); crescimento de longo prazo mantido constante no DDM (perturb\u00e1-lo pode quebrar a guarda CoE > g_long)",
          "Choques absolutos com sinal e horizontes relativos \u00e0 taxa terminal preservam a ordem de avaliação pessimista \u2264 base \u2264 otimista para crescimento positivo e negativo",
        ],
      },
      {
        title: "Ressalvas",
        bullets: [
          "Bancos e financeiras são automaticamente direcionados ao modelo de Retorno Excedente (Damodaran Cap. 21)",
          "REITs são automaticamente direcionados ao DDM; a proxy separada NI+D&A não é FFO da Nareit",
          "ETFs são ignorados — sem valor intrínseco independente das participações",
          "Estimativas de crescimento são retrospectivas (ROIC/ROE histórico, CAGR de lucros)",
          "Todos os modelos são estimativas — use como uma entrada junto com análise qualitativa",
          "Sobrescrições de modelo permitem forçar FCFE, DDM ou Retorno Excedente em qualquer ticker",
        ],
      },
      {
        title: "Desenho do modelo",
        description:
          "A avaliação usa dados do yfinance ou da Sharadar com crescimento baseado em ROIC, DCF de dois estágios, DDM de modelo H e inversões de Munger.",
        bullets: [
          "Taxa de crescimento — usa ROIC em vez de ROE quando recompras distorcem o ROE (Apple ROE: 2400%, ROIC: ~30%). Sem limites artificiais.",
          "DCF de dois estágios — crescimento desacelera linearmente da taxa calculada até o crescimento perpétuo (sem descontinuidade abrupta)",
          "DDM de modelo H — FIIs usam desconto de dividendos de dois estágios em vez de Gordon de estágio único",
          "Inversões de Munger — crescimento implícito, custo de capital próprio implícito e período de vantagem competitiva implícito",
          "Sinal do capital de giro — o yfinance reporta ΔWC ajustado por fluxo de caixa, então o modelo não o nega novamente",
          "Custo de capital próprio de FIIs — usa o CRP aditivo de Damodaran, então o risco-país conta uma única vez",
          "Taxa de desconto em BRL — o CoE BR usa a forma aditiva de Damodaran (US Rf + β×ERP + CRP), não SELIC + β×ERP, então o risco-país conta uma única vez",
        ],
      },
    ],
    netWorth: [
      {
        title: "Por que três métricas de retorno?",
        description:
          "Patrimônio é um livro-razão \u2014 cada registro é uma fotografia em um momento. Sem separar contribuições do mercado, toda métrica confunde os dois. Três lentes cobrem a pergunta 'como estou indo?' por ângulos complementares.",
        bullets: [
          "Variação simples (cartões YTD / Desde a última atualização / Total existentes) \u2014 mais fácil de ler; engana sempre que você contribuiu ou retirou",
          "TWR \u2014 Retorno Ponderado pelo Tempo; remove efeito das contribuições e responde 'a carteira realmente performou?'",
          "XIRR \u2014 TIR Ponderada pelo Dinheiro; usa data E valor de cada movimentação para responder 'que retorno EU obtive dado o momento das minhas movimentações?'",
        ],
      },
      {
        title: "TWR Modified Dietz",
        description:
          "Implementa a fórmula Modified Dietz (CFA Institute / GIPS 2020 \u00A7IV.A.1). Cada sub-período entre registros tem seu próprio retorno; movimentações são ponderadas pela fração do período após terem ocorrido. Os retornos sub-período são encadeados multiplicativamente em um TWR acumulado; se o intervalo total for \u226530 dias, é anualizado.",
        bullets: [
          "r = (V_close \u2212 V_open \u2212 \u03A3CF) / (V_open + \u03A3w_j\u00B7CF_j) onde w_j = (T \u2212 t_j) / T",
          "TWR acumulado = \u220F(1 + r_i) \u2212 1 entre sub-períodos",
          "TWR anualizado = (1 + acumulado)^(365 / dias_totais) \u2212 1, apenas quando dias_totais \u2265 30",
          "Sub-período excluído (retorna null) quando V_open \u2264 0 \u2014 a tabela marca com \u26A0",
          "Usado porque registros são irregulares; o TWR verdadeiro exigiria reavaliação a cada movimentação",
        ],
      },
      {
        title: "XIRR (ponderado pelo dinheiro)",
        description:
          "Resolve NPV(r) = \u03A3 cf_j / (1 + r)^((t_j \u2212 t_0)/365) = 0 para a taxa r. Convenção do Excel-XIRR: investimentos são fluxos NEGATIVOS (dinheiro saindo), retiradas são POSITIVOS. Internamente o motor inverte o sinal amigável (positivo = depósito) antes de resolver.",
        bullets: [
          "Newton-Raphson partindo de r = 0,1, com bisseção como alternativa em [\u22120,99; 10] quando Newton diverge",
          "Retorna null com motivo 'no_sign_change' se todos os fluxos têm o mesmo sinal (não há raiz real)",
          "Retorna null com motivo 'insufficient_flows' se há menos de duas movimentações",
          "Diverge do TWR exatamente quando o momento das contribuições importa \u2014 contribua antes de uma alta e XIRR > TWR; antes de uma queda forte e XIRR < TWR",
        ],
      },
      {
        title: "Convenções de movimentação",
        description:
          "As movimentações ficam vinculadas a cada registro \u2014 o editor abaixo do seletor de período grava no registro cujo período termina nessa data. A convenção de sinal é amigável (positivo = depósito, negativo = retirada); o motor inverte internamente para o XIRR.",
        bullets: [
          "Valor positivo = dinheiro ENTRANDO no seu patrimônio vindo de fora dos retornos de investimento (salário líquido, presente em dinheiro recebido, herança, venda de bem não rastreado)",
          "Valor negativo = dinheiro SAINDO do seu patrimônio que NÃO é perda de investimento (despesas de vida, impostos pagos do bolso, presente em dinheiro dado, compras grandes)",
          "Salários líquidos (após impostos) apenas — o salário bruto inclui a parcela que vai para o fisco e nunca entra no seu patrimônio",
          "Dois assalariados: entre o fluxo de cada cônjuge separadamente (auditoria mais limpa, o botão por titular é um clique), ou some em uma única entrada doméstica — TWR/XIRR são idênticos nos dois casos",
          "Crítico: se você lançar receitas mas pular despesas, o TWR sairá errado (vai atribuir custos de vida a baixo desempenho dos investimentos). Ou rastreie ambos, ou use um único fluxo mensal de 'poupança líquida = receitas − despesas'",
          "Movimentações em moedas que não a base usam as taxas de FX do registro pai para conversão; movimentações sem taxa disponível são descartadas (em vez de aplicar uma taxa errada)",
          "Registros sem movimentações fazem TWR == retorno simples para esse período — adicione movimentações para ver a divergência",
          "Titular é conveniência de digitação — não altera TWR ou XIRR (que são agregados por design).",
        ],
      },
      {
        title: "Lendo a tabela de detalhamento",
        description:
          "A tabela Detalhamento de Retorno por Período lista cada sub-período entre registros. Procure sub-períodos onde Simples diverge bastante do TWR \u2014 esse é o efeito das contribuições aparecendo.",
        bullets: [
          "Início / Fim \u2014 valor da carteira no início e fim do sub-período (na moeda base)",
          "Fluxo líquido \u2014 soma de todas as movimentações no sub-período",
          "TWR \u2014 retorno Modified Dietz do sub-período; \u26A0 se excluído (V_open \u2264 0)",
          "Simples \u2014 razão ingênua (V_close \u2212 V_open) / V_open; ignora movimentações totalmente",
          "Linha do gráfico TWR Acumulado vs linha simples tracejada conta a mesma história ao longo do tempo",
        ],
      },
      {
        title: "Ressalvas",
        bullets: [
          "Necessários ao menos 2 registros para calcular qualquer coisa; abaixo de 30 dias de intervalo total apenas TWR acumulado é mostrado (anualização não confiável)",
          "Toda matemática roda na sua moeda base; registros multi-moeda são convertidos via taxas de FX de cada registro",
          "Real vs. nominal: TWR/XIRR NÃO são ajustados pela inflação \u2014 refletem retornos nominais. Os cartões de variação simples também são nominais, então são diretamente comparáveis",
          "Se seus registros incluem ativos não investíveis (carros, casa própria), o TWR refletirá isso também; use pesos de propriedade por etiqueta para delimitar o cálculo se necessário",
        ],
      },
    ],
    quality: [
      {
        title: "F-Score",
        description:
          "Baseado no F-Score de Piotroski para formatos suportados de demonstrativos de ações e financeiras. Cada critério pontua 0 ou 1. Maior percentual do máximo = sinal de qualidade mais forte.",
        bullets: [
          "Ações não-financeiras (máx 18): Lucratividade (4), Alavancagem/Liquidez (5 incl. razão corrente > 1,2, dívida líquida/EBITDA ≤ 1), Eficiência (3 incl. margem bruta > 20%), Lucro ao Acionista (6)",
          "Instituições financeiras (máx 9): Pontuação baseada em ROE, diluição de ações, níveis e deltas de patrimônio/LPA/lucro líquido",
          "O F-Score de REITs/FIIs fica indisponível porque os provedores não expõem todos os ajustes de FFO da Nareit; NI+D&A aparece somente como proxy diagnóstica nomeada explicitamente.",
        ],
      },
      {
        title: "F-Score SMA e Composto de Quatro Pilares (Q+V+M+G)",
        description:
          "Períodos de Análise é o horizonte exato compartilhado pelo F-SMA, momento de lucros e momento de preço. Horizontes incompletos ficam indisponíveis. Os ativos são classificados dentro do seu grupo de tipo usando até quatro pilares alternáveis. A classificação final é uma política de produto Meridian; não é o método de construção de portfólio de Asness, Moskowitz & Pedersen (2013).",
        bullets: [
          "Qualidade (#Qual): ordena por F-SMA decrescente em exatamente N pares anuais de F-Score, que exigem N+1 demonstrativos (Piotroski 2000)",
          "Valor (#Val): ordena por Pre\u00e7o/Valor Justo crescente \u2014 menor P/FV = mais subvalorizado. P/FV vem da aba Avalia\u00e7\u00e3o; linhas sem resultado de DCF (ou com valor justo n\u00e3o positivo) s\u00e3o ignoradas. O bot\u00e3o fica acinzentado quando n\u00e3o h\u00e1 Avalia\u00e7\u00e3o em cache.",
          "Momento (#Mom): ordena por momento de pre\u00e7o \u2014 100 \u00d7 inclina\u00e7\u00e3o \u00d7 R\u00b2 sobre exatamente 12\u00d7N pre\u00e7os mensais completos",
          "Crescimento (#Cresc): ordena por momento de LPA ou, para REITs, pela proxy explicitamente nomeada NI+D&A \u2014 100 \u00d7 inclina\u00e7\u00e3o \u00d7 R\u00b2 sobre exatamente N observa\u00e7\u00f5es anuais",
          "Classificação final = soma reclassificada das posi\u00e7\u00f5es dos pilares habilitados (menor = melhor). Linhas sem dado em qualquer pilar habilitado recebem composto nulo \u2014 sem imputa\u00e7\u00e3o de pior caso.",
          "Fluxo: rode Avalia\u00e7\u00e3o primeiro para popular P/FV \u2192 habilite Valor junto com Qualidade + Momento + Crescimento \u2192 leia a coluna de classificação.",
        ],
      },
      {
        title: "Pontuação de FIIs",
        description:
          "FIIs (Fundos Imobiliários) usam um sistema de pontuação separado baseado em métricas de avaliação do FundsExplorer.",
        bullets: [
          "Pontuação P/VP: classifica por Preço / Valor Patrimonial (menor P/VP = melhor = menor pontuação)",
          "Pontuação P/PV: classifica pelo valor presente do modelo H exibido usando beta por ticker e CoE aditivo de Damodaran (US Rf + beta × ERP EUA + CRP Brasil)",
          "A pontuação é a soma bruta das posições P/VP e P/PV; a classificação é a posição de competição dessa soma. Sem um dos componentes, pontuação e classificação ficam indisponíveis.",
        ],
      },
      {
        title: "Fluxo de Trabalho: Filtrar → Favoritar → Avaliar",
        bullets: [
          "1. Importe um índice (S&P 500 ou NASDAQ 100) ou adicione gestoras de FIIs para filtragem em massa",
          "2. Use as abas de tipo (Ações, Financeiras, REITs, FIIs) e ordene por classificação ou F-SMA",
          "3. Alterne os pilares de classificação (Qualidade, Crescimento, Momento) para encontrar seu equilíbrio preferido",
          "4. Favorite seus preferidos para adicioná-los à sua lista de acompanhamento",
          "5. Mude para a aba Avaliação para executar o DCF nas ações da lista de acompanhamento",
        ],
      },
    ],
  },

  netWorth: {
    title: "RASTREADOR DE PATRIMÔNIO",
    accessibility: {
      viewMode: "Visualização do patrimônio",
      variationCurrency: "Moeda da variação do período",
      rebalanceMode: "Modo de rebalanceamento",
      targetMode: "Modo de meta",
      groupName: "Nome do titular ou grupo",
      categoryName: "Nome da categoria",
      accountName: "Nome da conta",
      snapshotDate: "Data do registro",
    },
    privacy: {
      show: "Mostrar valores",
      hide: "Ocultar valores",
      hiddenValue: "Oculto no modo de privacidade",
    },
    sidebarTabs: {
      snapshots: "REGISTROS",
      settings: "CONFIGURAÇÕES",
    },
    snapshotList: "Registros",
    addSnapshot: "+ ADICIONAR REGISTRO",
    editSnapshot: "Editar Registro",
    deleteSnapshot: "Excluir",
    date: "Data",
    dateISO: "Data (AAAA-MM-DD)",
    totals: "Totais",
    persons: "Por Pessoa",
    strategies: "Estratégias",
    fxRates: "Taxas de Câmbio",
    passiveIncome: "Renda Passiva",
    baseCurrency: "Moeda Base",
    displayCurrencies: "Moedas de Exibição",
    baseCurrencyInfo:
      "A moeda do TWR e da XIRR. Contas e novas movimentações sem moeda própria usam esta moeda.",
    displayCurrenciesInfo:
      "As moedas dos cartões de patrimônio, da tabela de contas e dos gráficos. Os cartões de variação usam a primeira moeda. A moeda base sempre fica nesta lista.",
    addDisplayCurrency: "Adicionar moeda de exibição",
    aggregateColumns: {
      title: "Mostrar colunas",
      info: "Selecione as colunas da tabela de contas. Arraste o cabeçalho de uma coluna para mudar a ordem. Uma tabela estreita oculta os cabeçalhos.",
      costBasis: "Custo",
      value: "Valor",
      pl: "L/P",
      plPercentOfCost: "L/P {pct}",
      costBasisInfo:
        "O valor pago pelas posições, na moeda base. Fica indisponível quando uma posição não tem custo.",
      valueInfo: "O valor atual, na moeda base.",
      plInfo:
        "Valor menos custo, na moeda base. Fica indisponível quando o custo está indisponível.",
    },
    showColumns: {
      pctOfTotal: "% do Total",
      pctOfTotalShort: "% do Total",
      pctOfTotalInfo: "A participação da linha no patrimônio total, na primeira moeda de exibição.",
      assetClass: "Classe de ativo",
      assetClassInfo:
        "A classe de ativo da linha. Uma linha com mais de uma classe mostra Multi-ativos.",
      tags: "Etiquetas",
      tagsInfo: "As etiquetas da linha. Adicione uma etiqueta da lista Etiquetas Disponíveis.",
      dragToReorder: "Arraste para reordenar",
    },
    assetClassesSidebar: {
      title: "Classes de ativo",
      info: "As classes de ativo que você pode atribuir a categorias e posições. Remover uma classe limpa cada referência a ela.",
      addPlaceholder: "Nova classe…",
      addInfo:
        "Digite um nome e selecione Adicionar. Categorias e posições podem então usar a nova classe.",
      add: "Adicionar",
      rename: "Renomear",
      remove: "Remover",
      confirm: "Confirmar",
      cancel: "Cancelar",
      confirmRemove: "Remover? Refs limpam.",
      mergeInto: "Mesclar em {target}?",
      mergeTargetConflict:
        "Essas metas de alocação não podem ser mescladas sem inventar uma nova divisão entre ativos. Revise as metas primeiro.",
      changedRemotely:
        "As referências de classe de ativo mudaram enquanto a confirmação estava aberta. Nada foi alterado; revise e confirme novamente.",
      empty: "Nenhuma classe ainda.",
      unnamed: "(sem nome)",
    },
    importJson: "Importar JSON",
    exportJson: "Exportar JSON",
    importExport: "Importar / Exportar",
    importSuccess: "Importado com sucesso",
    importError: "Formato JSON inválido",
    importTooLarge: "Este arquivo excede o limite suportado de importação do Patrimônio.",
    reloadServer: "Recarregar do servidor",
    replacementDirty:
      "Alterações não salvas do Patrimônio seriam descartadas. Exporte-as primeiro ou descarte-as explicitamente para continuar.",
    discardAndContinue: "Descartar e continuar",
    keepEditing: "Continuar editando",
    corruptConfigWarning:
      "Os dados salvos de Patrimônio estão corrompidos. Gravações automáticas foram bloqueadas. Importe ou verifique os valores locais e então substitua explicitamente a cópia corrompida.",
    repairCorruptConfig: "SUBSTITUIR CÓPIA SALVA",
    confirmCorruptRepair: "CONFIRMAR SUBSTITUIÇÃO",
    noSnapshots: "Nenhum registro ainda. Adicione um ou importe do JSON.",
    saveConflict:
      "Os dados salvos alteraram o mesmo campo enquanto este rascunho estava aberto. Nada foi sobrescrito. Carregue a versão salva e refaça sua edição.",
    saveInvalid: "Este rascunho contém dados financeiros inválidos e não foi salvo.",
    privacyEditDisabled: "Desative Ocultar valores antes de editar dados financeiros.",
    missingFinancialSource:
      "{count} conta(s) não têm uma fonte financeira comprovada. Totais e retornos ficam indisponíveis até que cada conta tenha saldo direto ou posições/caixa estruturados.",
    destructiveChangedRemotely:
      "As contas mudaram enquanto a confirmação estava aberta. Nada foi excluído; revise e confirme novamente.",
    loadSavedVersion: "Carregar versão salva",
    stats: {
      latestNetWorth: "Patrimônio",
      ytdChange: "Variação no Ano",
      momChange: "Desde a última atualização",
      allTimeGrowth: "Crescimento Total",
      latestNetWorthInfo:
        "O valor total de todas as contas no registro mais recente, nesta moeda. Saldos negativos reduzem o total.",
      ytdChangeInfo:
        "A variação entre o último registro do ano anterior e o registro mais recente, na primeira moeda de exibição. Aparece só quando o registro mais recente é do ano atual.",
      momChangeInfo:
        "A variação entre o registro anterior e o registro mais recente, na primeira moeda de exibição. A segunda linha mostra o valor e os dias entre os dois registros.",
      allTimeGrowthInfo:
        "A variação percentual entre o primeiro registro e o registro mais recente, na primeira moeda de exibição. Inclui depósitos e retiradas. O TWR os remove.",
      daysShort: "{n}d",
      twrAnn: "TWR (anualizado)",
      twrCum: "TWR (acumulado)",
      xirr: "XIRR",
      twrSubAnn: "Ponderado pelo tempo, a.a.",
      twrSubCum: "Ponderado pelo tempo, total",
      xirrSub: "TIR ponderada pelo dinheiro",
      xirrUnavailableNoRoot: "Não há uma taxa única dentro do intervalo de XIRR suportado.",
      xirrUnavailableAmbiguous:
        "Não foi possível estabelecer uma XIRR única com estas movimentações.",
      xirrUnavailableInputs: "As movimentações disponíveis não permitem definir a XIRR.",
      xirrUnavailablePrivate: "A XIRR está indisponível porque seus dados precisam de atenção.",
      excludedCashflows: "{count} movimentação(ões) excluída(s): falta FX",
      returnsUnavailableTitle: "Análise de retorno indisponível",
      returnsUnavailableInvalidCashflows:
        "{count} movimentação(ões) têm data fora do período ou não possuem FX da data da transação. Revise as movimentações e atualize o FX.",
      returnsUnavailableMissingSnapshotTotal:
        "A avaliação de um registro está indisponível. Revise posições e FX e atualize o FX.",
      returnsUnavailableDuplicateDate:
        "As datas dos registros estão duplicadas ou inconsistentes. Corrija-as antes de usar a análise de retorno.",
      returnsUnavailableNonPositiveCapital:
        "A base de capital da carteira é zero ou negativa; por isso, TWR e XIRR não são significativos. Revise passivos e valores dos registros antes de usar métricas de desempenho.",
      returnsUnavailableNumericOverflow:
        "A aritmética do retorno excedeu o intervalo numérico suportado. Revise valores excepcionalmente altos de registros ou movimentações antes de usar as métricas.",
      returnsUnavailableGeneric:
        "Os dados necessários para o retorno estão indisponíveis. Revise registros e movimentações antes de usar as métricas.",
      returnsUnavailablePrivate:
        "A análise de retorno está indisponível porque dados obrigatórios de registros ou movimentações precisam de atenção.",
      refreshReturnFx: "Atualizar todo o FX",
      fetchingSnapshotFx: "Buscando taxas de câmbio para as datas dos registros…",
      twrAnnInfo:
        "Retorno Ponderado pelo Tempo remove o efeito de depósitos e retiradas \u2014 o padrão para medir a performance da carteira independente das contribuições. Anualizado via Modified Dietz na moeda base. Carteiras de ações típicas: 5\u201310% a.a. no longo prazo.",
      twrCumInfo:
        "Retorno Ponderado pelo Tempo remove o efeito de depósitos e retiradas. Versão acumulada exibida quando o histórico tem menos de 30 dias (anualização não confiável).",
      xirrInfo:
        "TIR Ponderada pelo Dinheiro \u2014 a taxa que zera o VPL de todas as suas movimentações (depósitos, retiradas e valor atual). Reflete SEU retorno real, incluindo o momento das contribuições. Diverge do TWR quando você aporta mais em períodos bons ou ruins.",
    },
    charts: {
      netWorthOverTime: "PATRIMÔNIO AO LONGO DO TEMPO",
      periodVariation: "VARIAÇÃO POR PERÍODO",
      cumulativeTwr: "TWR ACUMULADO vs RETORNO SIMPLES",
      netWorthAccessible: "Patrimônio ao longo do tempo",
      variationAccessible: "Variação do patrimônio por período",
      returnsAccessible: "Retornos acumulados ponderado pelo tempo e simples",
    },
    cashflows: {
      repairTitle: "Fluxos fora do período de seu registro",
      repairEntry: "{date}: {amount}, atualmente no registro {snapshot}.",
      repairReview: "Revisar correção do período",
      repairConfirm:
        "Mover este fluxo para o período encerrado no registro {snapshot}? A data, o valor, a moeda e a cotação cambial da transação permanecem iguais. Isso altera apenas o rascunho.",
      repairMove: "Mover fluxo",
      repairCancel: "Cancelar",
      repairMoved: "Fluxo movido no rascunho. Revise os retornos antes de salvar ou exportar.",
      repairStale: "O rascunho mudou. Revise a correção novamente; nada foi movido.",
      repairUnavailable:
        "Não há destino seguro disponível. Revise a data da transação e as datas dos registros; nenhum valor foi alterado.",
      title: "Movimentações deste período",
      entry: "entrada",
      entries: "entradas",
      tableRegion: "Entradas de movimentações",
      empty:
        "Nenhuma movimentação registrada. Adicione depósitos ou retiradas para que TWR/XIRR consiga separá-los do retorno do mercado.",
      date: "Data",
      amount: "Valor",
      amountInfo:
        "Um valor positivo é um depósito na carteira. Um valor negativo é uma retirada. O TWR remove os dois. A XIRR usa as datas e os valores.",
      amountInput: "Valor da movimentação",
      invalidAmount: "Insira um valor válido para a movimentação.",
      currency: "Moeda",
      owner: "Titular",
      ownerHint:
        "De quem \u00e9 esse sal\u00e1rio / transfer\u00eancia. Conjunto = sem titular espec\u00edfico. Apenas conveni\u00eancia de digita\u00e7\u00e3o e subtotais por titular; n\u00e3o afeta TWR/XIRR.",
      joint: "Conjunto",
      note: "Nota",
      notePlaceholder: "Salário, transferência…",
      addDeposit: "Adicionar movimentação",
      addForOwner: "Adicionar movimenta\u00e7\u00e3o de {owner}",
      noPeriod:
        "Fluxos de caixa exigem um registro anterior. Adicione outro registro para definir um período.",
      dateOutsidePeriod: "Escolha uma data após {open} e até {close}, inclusive.",
      help: "Positivo = dep\u00f3sito, negativo = retirada. As movimenta\u00e7\u00f5es pertencem ao per\u00edodo que termina neste registro. TWR remove esse efeito (desempenho da carteira); XIRR usa as datas e valores (seu retorno ponderado pelo dinheiro). Titular \u00e9 conveni\u00eancia de digita\u00e7\u00e3o: cada pessoa tem sal\u00e1rio pr\u00f3prio, ent\u00e3o os bot\u00f5es por titular pr\u00e9-preenchem esse campo.",
    },
    ibkr: {
      errorStatementFxInvalid:
        "O extrato contém taxas de câmbio inválidas ou conflitantes. Exporte um novo extrato incluindo Base Currency Exchange Rate.",
      importButton: "Importar extrato IBKR",
      modalTitle: "Importar Extrato IBKR",
      sectionCash: "Caixa (do Net Asset Value)",
      sectionMatched: "Posições encontradas",
      sectionNew: "Novas posições",
      sectionRemoved: "Posições removidas",
      classRequired: "Selecione a classe de ativo",
      actionKeep: "Manter",
      actionDelete: "Excluir",
      acknowledgeDelete: "Confirmar exclusão",
      requiredDeletion:
        "Um extrato completo exige excluir antes de Aplicar as posições ausentes na IBKR.",
      duplicateLots:
        "Exclui {count} registro(s) de lote duplicado de {classes} durante a consolidação.",
      statementTooLarge: "Este extrato excede o limite suportado de importação.",
      statementTooManyPositions: "Este extrato excede o limite suportado de {limit} posições.",
      errorTargetUnavailable: "O destino da importação não está mais disponível. Reabra o extrato.",
      errorPositionSymbolMissing: "A linha {row} de posição da IBKR não tem símbolo.",
      errorDuplicatePositionIdentity:
        "O extrato da IBKR repete a posição {ticker} em {currency} e não pode ser pré-visualizado.",
      errorStatementIdentityConflict:
        "O extrato da IBKR contém declarações conflitantes de conta, moeda-base ou período e não pode ser pré-visualizado.",
      errorUnterminatedQuote:
        "O extrato da IBKR contém um campo entre aspas não terminado e não pode ser pré-visualizado.",
      errorInvalidQuotePlacement:
        "O extrato da IBKR contém aspas em uma posição inválida no CSV e não pode ser pré-visualizado.",
      errorBaseCurrencyMissing:
        "O extrato da IBKR não declara uma moeda-base válida e não pode ser importado.",
      errorIdentityUnavailable:
        "A identidade segura do extrato não está disponível neste ambiente; a importação não foi aplicada.",
      account: "Conta",
      base: "Base",
      date: "Data",
      close: "Fechar",
      linkAccount: "Confirmo que {account} é a conta IBKR {brokerAccount}.",
      linkAccountPrivate: "Confirmo que esta é a conta IBKR correta.",
      linkAccountHelp:
        "O Meridian guarda este número para detectar extratos de outra conta. Nenhuma conexão com a IBKR é criada.",
      thisAccount: "esta conta Meridian",
      dateMismatch:
        "Extrato: {statementDate} · Registro: {snapshotDate}. Você pode importar; os saldos serão os da data do extrato. A data do registro não muda.",
      dateMismatchPrivate:
        "As datas do extrato e do registro são diferentes. Você pode importar; os saldos serão os da data do extrato. A data do registro não muda.",
      accountMissing:
        "O extrato não contém o número da conta. Exporte um extrato que inclua esse número.",
      accountMismatch:
        "Este extrato pertence a outra conta IBKR. Escolha a conta ou o arquivo correto.",
      confirmAccount: "Confirme a conta IBKR acima para habilitar a importação.",
      invalidImportDates:
        "O extrato e o registro precisam de datas válidas. Corrija a data ausente ou inválida e reabra a importação.",
      cashMissing:
        "O saldo em caixa está ausente. Exporte um extrato completo que inclua Net Asset Value.",
      reviewParserWarnings:
        "Resolva os avisos de leitura abaixo e reabra o extrato antes de importar.",
      reviewReconciliation:
        "O extrato não confere com o NAV. Revise os detalhes da conciliação antes de importar.",
      alreadyImported: "Este extrato já foi importado nesta conta e neste registro.",
      chooseClasses:
        "Escolha uma classe de ativo para cada nova posição abaixo para habilitar a importação.",
      reviewDeletions:
        "Confirme cada exclusão em Posições removidas abaixo para habilitar a importação.",
      snapshotConflict:
        "Este extrato ou conta da corretora já está vinculado a outra conta Meridian neste registro: {account}.",
      snapshotConflictPrivate:
        "Este extrato ou conta da corretora já está vinculado a outra conta Meridian neste registro.",
      anotherAccount: "outra conta",
      warningsPresent: "Há avisos de importação",
      cash: "Caixa",
      nav: "NAV",
      amount: "Valor",
      currency: "Moeda",
      quantity: "Qtd.",
      cost: "Custo",
      value: "Valor",
      update: "atualizar",
      createClass: "+ Criar…",
      className: "Nome da classe",
      none: "Nenhum",
      assetClassFor: "Classe de ativo para {position}",
      newClassNameFor: "Nome da nova classe para {position}",
      importedPosition: "posição importada {index}",
      deletePosition: "Excluir {position}",
      applyButton: "Aplicar {n} importações",
      applying: "Aplicando…",
      cancelButton: "Cancelar",
      stalePreview: "Esta prévia está desatualizada. Revise a importação novamente.",
      cashUpdate: "atualizar",
      cashNoChange: "sem alteração",
      errorNotIbkr: "Extrato de atividade IBKR inválido",
      navReconcile: {
        ok: "Reconcilia com o NAV da IBKR (dentro da tolerância)",
        warn: "O total importado {ourSubtotal} difere do NAV {expected} em {delta}. Verifique posições ausentes ou mal interpretadas.",
        unavailable: "Reconciliação com NAV indisponível",
        unavailableCash: "Reconciliação com NAV indisponível: falta o caixa do extrato",
        unavailableBaseCurrency:
          "Reconciliação com NAV indisponível: falta a moeda-base do extrato",
        unavailableFx:
          "Reconciliação com NAV indisponível: faltam taxas FX para {currencies} no extrato. Exporte-o incluindo Base Currency Exchange Rate.",
        unavailableAmbiguousFx:
          "Reconciliação com NAV indisponível: há caminhos de FX conflitantes para {currencies}",
        privateOk: "conciliado",
        privateAttention: "requer atenção",
        privateUnavailable: "indisponível",
      },
    },
    returns: {
      period: "Período",
      open: "Início",
      close: "Fim",
      netFlow: "Fluxo líquido",
      twr: "TWR",
      simple: "Simples",
      excludedReason: "Sub-período excluído do TWR (valor inicial ≤ 0).",
    },
    tables: {
      annualSummary: "RESUMO ANUAL",
      allSnapshots: "TODOS OS REGISTROS",
      returnsBreakdown: "DETALHAMENTO DE RETORNO POR PERÍODO",
      year: "Ano",
      variation: "Variação",
      pctChange: "% Variação",
      total: "Total",
      breakdown: "DETALHAMENTO",
      byPerson: "POR PESSOA",
      byStrategy: "POR ESTRATÉGIA",
      passiveIncomePotential: "POTENCIAL DE RENDA PASSIVA",
    },
    personLabels: {
      Sam: "Sam",
      Alex: "Alex",
      Joint: "Conjunto",
      Unassigned: "Não atribuído",
    },
    strategyLabels: {
      passive: "Passivo",
      active: "Ativo",
      income: "Renda",
      cash: "Caixa",
    },
    accountTree: {
      title: "POR CONTA",
      account: "CONTA",
      grandTotal: "TOTAL",
      currencyColumnInfo:
        "O valor nesta moeda de exibição. Os valores em outras moedas usam as taxas de câmbio da data do registro. Um valor fica indisponível quando falta uma taxa.",
      currencyCommitBlocked:
        "Verifique o FX antes de editar esta conta; a conversão está indisponível ou conflitante para {pairs}.",
      currencyCommitNumericOverflow:
        "Esta edição não pode ser convertida com segurança porque o resultado excede o intervalo numérico suportado.",
      moveOwnershipWarning:
        "Mover {account} de {from} para {to} altera a atribuição de propriedade.",
      moveCategoryOwnershipWarning:
        "Mover a categoria {category} de {from} para {to} altera a atribuição de propriedade de todas as contas nela.",
      moveOwnershipConfirm: "Mover mesmo assim",
      moveChangedRemotely:
        "As contas mudaram enquanto a confirmação de movimento estava aberta. Nada foi movido; revise e tente novamente.",
      categoryCollision:
        "Esse proprietário já possui esta categoria. Renomeie ou una a categoria de destino antes de movê-la.",
      noAccounts: "Sem dados de contas. Importe do Excel.",
      expandAll: "Expandir tudo",
      collapseAll: "Recolher tudo",
      expandSidebar: "Abrir configurações de Patrimônio",
      collapseSidebar: "Fechar configurações de Patrimônio",
      resizeSidebar: "Redimensionar barra lateral de configurações do Patrimônio",
      autoComputedFromHoldings: "Calculado automaticamente a partir dos ativos",
      autoComputedFromCash: "Calculado automaticamente a partir do caixa",
    },
    totalEquity: {
      title: "PATRIMÔNIO TOTAL",
    },
    tagWeight: {
      clickToEdit: "Clique para definir % de propriedade",
      edit: "Editar propriedade de {tag}",
      ownershipWarning: "\u2260 100%",
      ownershipTooHigh: "Insira 0-100; pesos de proprietário não podem exceder 100%.",
    },
    invalidNumber: "Insira um número válido ou deixe em branco para limpar.",
    invalidNumberShort: "Número inválido",
    invalidCurrency: "Insira um código de moeda normalizado com três letras.",
    tagBreakdown: {
      title: "DETALHAMENTO POR ETIQUETA",
      ownerTags: "POR PROPRIETÁRIO",
      generalTags: "POR ETIQUETA",
      noTags: "Nenhuma etiqueta atribuída. Clique duas vezes para adicionar etiquetas às contas.",
      noOwnerTags:
        "Sem etiquetas de proprietário. Atribua etiquetas a grupos com pesos de propriedade.",
      noGeneralTags: "Sem etiquetas gerais atribuídas.",
    },
    assetClassBreakdown: {
      title: "POR CLASSE DE ATIVOS",
      columnHeader: "Classe de Ativos",
      multiAsset: "Multi-ativos",
      noLinked: "Nenhuma conta com dados de ativos.",
      uncategorized: "Sem classificação",
      inheritedFrom: "Herdado da categoria",
      selectAssetClass: "Selecionar classe...",
      none: "Nenhum",
      createNew: "Criar",
      missingWarning: "contas sem classe de ativos:",
      holdingsNeedClasses: "Ativos precisam de nomes de classe \u2014 expanda para atribuir",
    },
    assetClassAllocation: {
      title: "ALOCAÇÃO POR CLASSE DE ATIVOS",
      showCharts: "Mostrar gráficos",
      showChartsInfo: "Mostra ou oculta os gráficos de rosca da alocação por classe de ativos.",
      info: "Mostra gráficos de rosca da alocação por classe de ativos: um para todas as contas e um para cada proprietário. Os gráficos mostram só valores positivos.",
      globalTitle: "ALOCAÇÃO GLOBAL POR CLASSE DE ATIVOS",
      ownerTitle: "ALOCAÇÃO POR CLASSE DE ATIVOS - {owner}",
      grossAssets: "ativos brutos",
      global: "Global",
      noPositive: "Nenhuma classe de ativo positiva para mostrar.",
      chartedVsNet: "Exibido {charted} em ativos brutos · patrimônio líquido {net}",
      liabilitiesOmitted:
        "Classes negativas ficam fora do donut; os gráficos mostram apenas ativos brutos positivos ({amount}).",
      fxOmitted: "Alguns valores ficam fora porque o FX está ausente ou não comprovado: {classes}.",
      userClassQualifier: "{name} — classe do usuário",
      cashQualifier: "{name} — saldo em caixa",
      uncategorizedQualifier: "{name} — reserva sem classificação",
      unassignedFootnote:
        "Propriedade não atribuída: líquido {net}; ativos brutos {gross}; passivos {liabilities}. Não exibida como gráfico de usuário.",
    },
    rebalance: {
      cashTarget: "Meta de saldo",
      cashTargetAmount: "Valor da meta de saldo",
      cashTargetAllocationUnavailable:
        "O rebalanceamento percentual precisa de valor positivo após reservar o saldo. Use metas em valor ou reduza a meta de saldo.",
      cashTargetCurrency: "Moeda da meta de saldo",
      targetModeZeroParent:
        "Para mudar para percentuais, cada grupo com investimentos precisa de uma meta de valor positiva. Metas de valor zero continuam válidas no modo de valores.",
      targetModeTargetsUnavailable:
        "A conversão exige totais de metas de grupos e investimentos consistentes. Revise as metas antes de mudar a unidade.",
      holdingTargetsUnavailable:
        "Rebalanceamento pausado: ajuste as metas dos investimentos ao grupo.",
      holdingCashMismatch:
        "As metas dos investimentos somam {sum}; a meta do grupo é {target}. Diferença: {difference}.",
      holdingPercentageMismatch:
        "As metas dos investimentos somam {sum}%; devem somar 100% dentro deste grupo.",
      holdingTargetsInvalid:
        "As metas dos investimentos devem ser valores finitos não negativos, ou percentuais de 0% a 100%.",
      useHoldingTotal: "Usar {amount} para o grupo",
      targetsIncomplete: "Metas dos grupos: {sum}% — revise as metas dos investimentos",
      cashToAdd: "A adicionar",
      cashAboveTarget: "Acima da meta",
      cashAtTarget: "Na meta",
      cashTargetUnavailable: "Meta de saldo indisponível: verifique o saldo e atualize o câmbio.",
      cashTargetInvalidInvestments:
        "Verifique as metas dos investimentos: valores não negativos ou percentuais que somem 100%.",
      afterTrades: "Após as operações de investimento propostas",
      noNetTransfer: "sem transferência líquida",
      transferIn: "transferir para a conta",
      transferOut: "transferir da conta",
      title: "REBALANCEAMENTO",
      investOnly: "APENAS INVESTIR",
      fullRebalance: "REBALANCEAMENTO TOTAL",
      threshold: "Limite",
      thresholdInfo:
        "O desvio permitido em relação à alocação alvo, em porcentagem. Um desvio acima deste valor aparece em vermelho.",
      thresholdRange: "Insira um limite de 0% a 50%.",
      targetPercentRange: "Insira uma meta de 0% a 100%.",
      targetCashRange: "Insira um valor-meta igual ou maior que zero.",
      targetModeUnavailable:
        "Atualize as avaliações ausentes antes de converter as metas de alocação.",
      unavailable:
        "Rebalanceamento indisponível: verifique o FX e informe metas válidas que conservem o total.",
      arithmeticUnavailable:
        "Rebalanceamento indisponível: um valor intermediário ou ação excede o intervalo numérico compatível.",
      actual: "atual",
      action: "ação",
      drift: "desvio",
      cashDriftUnavailable:
        "Desvio das metas em dinheiro indisponível: o valor líquido da conta não é positivo.",
      targetsValid: "Metas: {sum}% ✓",
      targetsInvalid: "Metas: {sum}% (deveria ser 100%)",
      modeHelp:
        "O modo (Somente investir / Rebalanceamento completo) é definido por conta na seção de ativos.",
      totalTarget: "Meta total: {amount}",
    },
    holdings: {
      title: "ATIVOS",
      addAssetClass: "+ Classe de Ativo",
      addHolding: "+ Ativo",
      edit: "EDITAR",
      done: "CONCLUIR",
      cash: "Caixa",
      cashBalance: "Saldo em caixa",
      cashFxDate: "Câmbio · {date}",
      cashFxDetails: "Conversão do caixa",
      cashFxUnavailable: "Câmbio indisponível · revise as cotações do registro",
      addInvestment: "+ Adicionar investimento",
      cashCurrency: "Moeda do caixa",
      cashSettings: "Configurações do saldo em caixa",
      cashSettingsHint:
        "Clique duas vezes ou pressione Enter para definir ou remover uma meta de saldo.",
      cashCurrencyInfo:
        "Moeda em que o saldo de caixa está mantido; o caixa permanece ao par, com custo igual ao valor.",
      noHoldings: "Sem ativos.",
      manualSource: "O saldo direto é a fonte financeira ativa.",
      inactiveStructuredData:
        "O saldo direto está ativo; posições ou caixa armazenados estão inativos e excluídos.",
      useStructured: "Usar posições estruturadas",
      useDirect: "Usar saldo direto",
    },
    fxRatesCard: {
      title: "TAXAS DE CÂMBIO",
      refresh: "Atualizar",
      refreshTitle: "Buscar taxas na data deste registro",
      refreshAll: "Atualizar todos",
      refreshAllTitle: "Rebuscar câmbio de cada registro, na data de cada um",
      refreshAllConfirm: "Atualizar todos os {n} registros, cada um na sua data?",
      confirmRefreshAll: "Confirmar atualização do FX de todos os registros",
      cancelRefreshAll: "Cancelar atualização do FX de todos os registros",
      refreshingAll: "Atualizando {done}/{total}…",
      lastRefreshed: "Última atualização",
      ratesAsOf: "Cotação de",
      ratesAsOfTitle:
        "Data de mercado das taxas — o último pregão na data do registro ou antes dela",
      neverRefreshed: "Nunca atualizado",
      partialRefresh: "Atualização parcial; falta {pairs}",
      partialCashflows: "Falta FX da data da transação para {count} movimentação(ões)",
      partialCashflowsPrivate: "O FX das movimentações precisa de atenção",
      fxWarnings: "{count} valor(es) indisponível(is): verifique {pairs}",
      numericWarnings:
        "{count} valor(es) indisponível(is) porque a aritmética excedeu o intervalo numérico suportado",
      rateDateRange: "Datas das cotações",
      rateDateRangeTitle: "Datas de mercado mais antiga e mais recente entre as cotações exibidas",
    },
    tags: {
      available: "Etiquetas Disponíveis",
      addTag: "+ Adicionar Etiqueta",
      addExisting: "Adicionar uma etiqueta existente",
      remove: "Remover {tag}",
      newPlaceholder: "Nome da etiqueta…",
      newInfo:
        "O nome de uma nova etiqueta. Pressione Enter ou + Adicionar Etiqueta para adicioná-la às Etiquetas Disponíveis.",
      info: "Etiquetas que você pode adicionar aos grupos de contas. Uma etiqueta com peso de propriedade abaixo de 100% é uma etiqueta de proprietário. As outras são etiquetas gerais.",
    },
    addGroup: "+ Adicionar Grupo",
    addCategoryToGroup: "+",
    removeGroupConfirm: "Excluir grupo?",
    removeCategoryConfirm: "Excluir categoria?",
    removeAccountConfirm: "Excluir a conta {name}?",
    removeAccountImpact: "A conta e todos os seus ativos serão removidos deste rascunho.",
    newAccountPlaceholder: "clique para nomear...",
    confirmYes: "Sim",
    confirmNo: "Não",
    doubleClickHint: "Clique duas vezes para editar",
    keyboardEditHint: "Pressione Enter para editar",
    baseCurrencyRequired: "A moeda-base é obrigatória e não pode ser removida.",
    holdingsTable: {
      name: "Nome",
      currency: "Moeda",
      quantity: "Quantidade",
      costBasis: "Custo",
      value: "Valor",
      pl: "L/P",
      weightPct: "Peso [%]",
      target: "Meta",
      targetPct: "Meta [%]",
      action: "Ação",
      dragHandle: "Mover ativo",
      dragAssetClass: "Reordenar classe de ativo",
      assetClass: "Classe de ativo",
      createNewClass: "+ Criar…",
      sortAsc: "Ordenar A→Z",
      sortDesc: "Ordenar Z→A",
      sortRestore: "Restaurar ordem original",
      collapseAssetClass: "Recolher classe de ativo {name}",
      expandAssetClass: "Expandir classe de ativo {name}",
      accountCostBasis: "Custo da conta",
      accountCostBasisInfo:
        "Custo da conta quando nem ativos nem um saldo de caixa dedicado são informados.",
      missingAccountCostBasisWarning: "Custo da conta ausente — L/P indisponível",
      missingAccountCostBasisInfo:
        "L/P não pode ser calculado para uma conta direta/manual até que o custo seja preenchido.",
      missingCostBasisWarning: "{count} ativos sem custo — L/P parcial",
      missingCostBasisInfo:
        "L/P não pode ser calculado para ativos que não sejam caixa sem custo de aquisição. Adicione o custo para incluí-los no L/P.",
      cashCostBasisDerivedInfo: "Caixa mantido ao par — custo = valor, L/P = 0.",
    },
    snapshotNav: {
      current: "Mais recente",
      viewing: "Visualizando",
      new: "+ Novo",
      delete: "Excluir",
      previous: "Registro anterior",
      next: "Próximo registro",
      list: "Escolher registro",
      deleteConfirm: "Excluir este registro?",
      deleteMovesCashflows:
        "Fluxos de caixa que passam para o período que termina em {date}: {count}",
      deleteDropsCashflows: "Fluxos de caixa excluídos com este registro: {count}",
      deleteBlockedOrphan:
        "Não é possível excluir este registro agora. Um fluxo de caixa deste registro ou do próximo tem uma data fora do período. Corrija ou exclua esse fluxo primeiro.",
      deleteBlockedOpening:
        "Não é possível excluir este registro agora. O próximo registro passa a ser o primeiro, e o primeiro registro não pode ter fluxos de caixa. Exclua primeiro os fluxos do próximo registro.",
      deleteBlockedConflict:
        "Não é possível excluir este registro. O próximo registro tem, ou teve, um fluxo de caixa com o mesmo ID. Exclua os fluxos deste registro, exclua o registro e depois adicione os fluxos novamente ao próximo.",
      invalidDate: "Use DD/MM/AAAA e escolha uma data ainda não utilizada",
      changedRemotely:
        "Este registro mudou enquanto a confirmação estava aberta. Nada foi excluído; revise novamente.",
      of: "de",
    },
    addAccount: "+ Conta",
    addCategory: "+ Categoria",
    removeAccount: "Remover",
    addFxPair: "+ Par FX",
    addSection: "+ Seção",
    noDetailedData: "Sem dados detalhados. Importe do Excel.",
  },

  budget: {
    title: "ORÇAMENTO",
    sidebarTitle: "CONFIGURAÇÕES",
    supportedBanks: "Bancos Suportados",
    baseCurrency: "Moeda base do orçamento",
    baseCurrencyInfo:
      "Moeda de todos os totais do orçamento. Transações em outras moedas são convertidas pela cotação da data da transação.",
    baseCurrencyLocked:
      "A moeda base não pode mudar enquanto existirem valores estáticos ou manuais. Remova primeiro esses valores na moeda base implícita.",
    importExport: "Importar / Exportar",
    fxRate: "Taxa de Câmbio (BRL/EUR)",
    fxRefresh: "Atualizar",
    importJson: "Importar JSON",
    exportJson: "Exportar JSON",
    reloadServer: "Recarregar do servidor",
    importSuccess: "Importado com sucesso",
    importError: "Formato JSON inválido",
    yearFxUnavailableTitle: "Totais anuais do orçamento indisponíveis",
    yearFxUnavailableBody:
      "{count} transação(ões) ainda precisa(m) de câmbio datado ({pairs}). Cartões, tabelas, projeções e gráficos anuais ficam ocultos em vez de mostrar totais parciais.",
    yearFxTotalsHidden: "Resolva as lacunas de câmbio datado para ver totais anuais confiáveis.",
    annualUntaggedTitle: "Os totais anuais excluem transações sem categoria",
    annualUntaggedBody:
      "{count} transações sem categoria estão excluídas de todos os totais anuais, taxa de poupança, gráficos e projeções. Abra os meses afetados para classificá-las.",
    repair: {
      title: "Os dados do orçamento precisam de reparo",
      body: "O orçamento salvo não pôde ser lido. O Meridian bloqueou as edições para não sobrescrever a cópia danificada. Redefina somente se quiser colocar essa cópia em quarentena e começar com um orçamento vazio.",
      reset: "Colocar em quarentena e redefinir",
      resetting: "Redefinindo…",
      localBody:
        "A cópia deste navegador não pôde ser lida. Recarregue o orçamento salvo e validado sem colocar os dados do servidor em quarentena.",
      restoreAfterReset: "Repare primeiro a cópia salva e depois recarregue-a aqui.",
      restore: "Recarregar orçamento salvo",
      restoring: "Recarregando…",
    },
    yearNav: {
      newYear: "+ Novo Ano",
      deleteYear: "Excluir Ano",
      previousYear: "Ano anterior",
      nextYear: "Próximo ano",
      maximumYear: "O ano 9999 é o último ano suportado no Orçamento.",
      deleteConfirm: "Excluir {year}?",
    },
    views: {
      yearly: "Anual",
      monthly: "Mensal",
      overview: "Visão geral",
    },
    importReview: {
      edit: "Editar / nota",
      edited: "editado",
      name: "Nome da transação",
      amount: "Valor no orçamento",
      note: "Nota",
      notePlaceholder: "O que você quer lembrar sobre esta transação?",
      original: "Registro original",
      originalHelp: "preservado para detectar duplicatas",
      sourceConflict: "Versões de origem diferentes ({count})",
      sourceConflictHelp:
        "As versões salvas divergem sobre o registro bancário. Todas são preservadas para detectar duplicatas; nenhuma é considerada a original. O valor no orçamento não mudou.",
      amountHelp:
        "Despesas são negativas; recebimentos são positivos. A edição afeta apenas o orçamento, não o registro bancário.",
      draftHelp: "Aplicar inclui as edições no rascunho do orçamento. Salvar grava o rascunho.",
      undo: "Desfazer edições",
      invalidAmount: "Digite um valor válido no formato numérico ativo.",
      invalidReview: "Confira o valor em destaque antes de aplicar.",
      changedRecord: "A moeda deste registro mudou. Desfaça as edições e revise novamente.",
      monthlyEdit: "Editar transação",
      applyEdits: "Aplicar ao rascunho",
      tableDraftHelp: "Aplicar atualiza a transação no rascunho. Salvar grava o rascunho.",
    },
    overview: budgetOverviewMessages,
    fxLoadingTitle: "Carregando câmbio das datas…",
    fxLoadingBody:
      "Buscando câmbio para {count} transação(ões) ({pairs}). Os totais convertidos aparecerão quando as taxas chegarem.",
    months: {
      1: "Janeiro",
      2: "Fevereiro",
      3: "Março",
      4: "Abril",
      5: "Maio",
      6: "Junho",
      7: "Julho",
      8: "Agosto",
      9: "Setembro",
      10: "Outubro",
      11: "Novembro",
      12: "Dezembro",
    },
    monthsShort: {
      1: "Jan",
      2: "Fev",
      3: "Mar",
      4: "Abr",
      5: "Mai",
      6: "Jun",
      7: "Jul",
      8: "Ago",
      9: "Set",
      10: "Out",
      11: "Nov",
      12: "Dez",
    },
    table: {
      item: "Item",
      median: "Mediana",
      average: "Média",
      total: "Total",
      pctIncome: "% da Receita",
      expand: "Expandir",
      collapse: "Recolher",
      totalIncome: "Receita Total",
      totalExpenses: "Despesas Totais",
      saldo: "Saldo",
      savingsRate: "Taxa de Poupança",
      addGroup: "+ Grupo",
      addCategory: "+ Categoria",
      addItem: "+ Item",
      deleteGroup: "Excluir grupo",
      deleteCategory: "Excluir categoria",
      deleteItem: "Excluir item",
      deleteConfirm: "Excluir?",
      confirmYes: "Sim",
      confirmNo: "Não",
      savingsRateMonthlyInfo:
        "Mediana e média resumem o mês típico: saldo mensal dividido pela receita mensal, excluindo meses sem receita mas mantendo meses reais de 0% de poupança. Podem diferir do Total anual porque a média de rácios mensais não é igual ao total poupado dividido pela receita total.",
      medianInfo:
        "A mediana dos meses que têm valor. Meses com zero não entram. A linha Taxa de Poupança tem sua própria explicação.",
      averageInfo:
        "A média dos meses que têm valor. Meses com zero não entram. A linha Taxa de Poupança tem sua própria explicação.",
      totalInfo:
        "A soma dos 12 meses. Na linha Taxa de Poupança, o saldo do ano dividido pela receita do ano.",
      pctIncomeInfo:
        "As despesas deste grupo em um mês, divididas pela receita total desse mês. Um mês sem receita não mostra valor.",
      totalIncomeInfo: "A soma de todos os grupos de receita em cada mês.",
      totalExpensesInfo:
        "A soma de todos os grupos de despesa, despesa discricionária e poupança em cada mês. Despesas são valores negativos.",
      saldoInfo:
        "Receita Total mais Despesas Totais em cada mês. Um saldo positivo é o dinheiro que sobra.",
      groupType: "Tipo de grupo",
      editGroupTypeHint:
        "Clique ou pressione Enter para alterar o tipo financeiro: receita, despesa ou despesa discricionária.",
      chooseGroupType: "Escolha o tipo…",
      groupTypeIncome: "Receita",
      groupTypeExpense: "Despesa",
      groupTypeDiscretionary: "Discricionária",
      groupTypeSavingsLegacy: "Poupança (legado)",
      caption: "Orçamento de {year}, valores em {currency}",
      openMonth: "Abrir {month}",
      editValueFor: "Editar {item}, {month}",
      itemValuesInfo:
        "Os valores mensais deste item, em {currency}. Selecione a célula de um mês para alterar o valor.",
      renameFor: "Renomear {item}",
      newGroupName: "Nome do novo grupo",
      newCategoryName: "Nome da nova categoria",
      newItemName: "Nome do novo item",
      create: "Criar",
      cancelCreate: "Cancelar",
      actions: "Ações",
      moveGroup: "Mover grupo {item}",
      moveCategory: "Mover categoria {item}",
      moveItem: "Mover item {item}",
      remoteActionCanceled:
        "Uma ação pendente do Orçamento foi cancelada porque o alvo mudou em outro lugar.",
    },
    monthly: {
      uploadCsv: "Enviar CSV",
      bankFilter: "Banco",
      allBanks: "Todos",
      date: "Data",
      payee: "Beneficiário",
      description: "Descrição",
      amount: "Valor",
      bank: "Banco",
      currency: "Moeda",
      currencyInfo:
        "Moeda da transação na linha importada do banco. {currency} é usado diretamente; valores em outras moedas são convertidos pela cotação da data da transação.",
      fxMissingWarning:
        "{count} transação(ões) fora da moeda base excluída(s) dos totais até haver câmbio datado: {pairs}",
      fxNoRate: "sem taxa datada",
      fxMissingDate: "sem data",
      arithmeticUnavailable: "valor indisponível porque o cálculo excede o intervalo compatível",
      tag: "Categoria",
      note: "Nota",
      untagged: "sem categoria",
      untaggedWarning: "transações sem categoria",
      manualEntries: "Entradas Manuais, valores em {currency}",
      manualEntryInfo:
        "Um valor em {currency} para este item e mês. O valor do item no mês soma este valor às transações desta categoria. Deixe o campo vazio para apagar o valor.",
      addTransaction: "+ Adicionar",
      removeTransaction: "Remover",
      monthSummary: "Resumo do Mês",
      noTag: "— selecionar categoria —",
      clearMonth: "Limpar mês",
      clearMonthConfirm: "Limpar {month} {year}?",
      importsHeader: "IMPORTAÇÕES ({n})",
      noImports: "Nenhuma importação para este mês ainda.",
      txCount: "{n} transação(ões)",
      removeBatchConfirm:
        "Remover as adições importadas? Alterações revisadas em transações existentes serão mantidas.",
      removeBatchFor: "Remover lote importado {fileName}",
      importBatchRemoved:
        "As adições importadas foram removidas. Alterações revisadas em transações que já existiam foram mantidas.",
      importHistory: "Histórico de importações",
      importCounts: "{added} adicionadas · {updated} atualizadas",
      hasActivity: "tem atividade no Orçamento",
      transactionsCaption: "Transações de {month} de {year}, valores em {currency}",
      summaryCaption: "Resumo de {month} de {year}, valores em {currency}",
      tagFor: "Categoria de {transaction}",
      applySuggestedTagFor: "Aplicar {tag} a {transaction}",
      noRowsForPeriod:
        "Nenhuma linha corresponde a {month} de {year}. Selecione o período real do extrato.",
      createTargetYearFirst: "Crie o ano de destino antes de alterar o período da transação.",
      transactionMoved: "Transação movida para {period}",
      targetMonthCleared:
        "A transação continua neste mês. {period} foi limpo depois da criação da transação, então ela seria excluída ao salvar. Adicione uma nova transação em {period}.",
      retryFx: "Tentar câmbio novamente",
      manualEntryFor: "Valor manual de {item}",
      importAlreadyInProgress:
        "Conclua ou feche a revisão atual antes de iniciar outra importação.",
      windows1252Warning: "O arquivo foi decodificado como Windows-1252 em vez de UTF-8.",
      noTransactionsFound: "Nenhuma linha de transação compatível foi encontrada neste arquivo.",
      importFailed: "Não foi possível importar o CSV.",
    },
    csvWarnings: {
      invalidAmount: "{bank}, linha {row}: valor inválido",
      blankAmount: "{bank}, linha {row}: valor em branco não foi importado",
      zeroAmount: "{bank}, linha {row}: valor zero não foi importado",
      conflictingDirections:
        "{bank}, linha {row}: entrada e saída são diferentes de zero; linha não foi importada",
      invalidDate: "{bank}, linha {row}: data inválida",
      truncatedRow: "{bank}, linha {row}: linha incompleta",
      noDkbRows: "Nenhuma linha de transação DKB foi encontrada",
      missingDkbColumns: "Faltam colunas obrigatórias no CSV do DKB",
      noN26Rows: "Nenhuma linha de transação N26 foi encontrada",
      missingN26Columns: "Faltam colunas obrigatórias no CSV do N26",
      noAmexRows: "Nenhuma linha de transação American Express foi encontrada",
      missingAmexColumns: "Faltam colunas obrigatórias no CSV da American Express",
      noC6Rows: "Nenhuma linha de transação C6 foi encontrada",
      missingC6Columns: "Faltam colunas obrigatórias no CSV do C6",
      unknownFormat: "Formato CSV não reconhecido",
      unknownBank: "Formato bancário não reconhecido",
    },
    autoTag: {
      modalTitle: "Revisar transações importadas",
      importingN: "Importando {n} transações",
      confident: "Pronto para aplicar",
      ambiguous: "Precisa de revisão",
      newMerchants: "Sem categoria sugerida",
      acceptAll: "Aceitar todos",
      applyN: "Aplicar {n} transações",
      applyUpdatesAdditions: "Aplicar {updates} atualizações + {additions} adições",
      applyUpdates: "Aplicar {updates} atualizações",
      applyAdditions: "Aplicar {additions} adições",
      alreadyInBudget: "Já no orçamento — escolha categorias para linhas pendentes",
      newRows: "Novas linhas",
      duplicateBatchWarning:
        "⚠ Este arquivo já foi importado em {date} como {fileName} ({n} transação(ões)). A reimportação vai reclassificar linhas existentes e adicionar novas.",
      importWarnings: "Avisos de importação",
      updates: "atualizações",
      additions: "adições",
      zeroChanges: "0 alterações",
      otherMonthsSkipped: "de outros meses ignoradas",
      pickTag: "escolha…",
      unavailableTag: "{tag} (indisponível)",
      tagFor: "Categoria de {tx}",
      removeRowFor: "Remover linha importada de {tx}",
      suppressedSuggestion: "Sem sugestão: ignorada antes",
      suppressedSuggestionTitle: "Uma linha importada ignorada antes corresponde a esta.",
      ghostChipSuffix: "?",
      resolveIdentityFor: "Resolver correspondência duplicada de {tx}",
      resolveDuplicate: "Resolver correspondência…",
      sameTransaction: "Mesma transação",
      distinctTransaction: "Adicionar separadamente",
      identityResolutionRequired:
        "Resolva {count} correspondência(s) duplicada(s) ambígua(s) antes de aplicar.",
      applyInvalidTag: "Uma categoria selecionada mudou. Revise a linha afetada e tente novamente.",
      applyConflict:
        "O orçamento mudou durante a revisão. Confira as correspondências e tente novamente.",
      none: "Nenhum",
      close: "Fechar revisão da importação",
    },
    stats: {
      monthlyAvg: "Média Mensal Despesas",
      savingsRate: "Taxa de Poupança",
      ytdBalance: "Saldo Acumulado",
      historicalBalance: "Saldo Registrado do Ano",
      plannedBalance: "Saldo Planejado do Ano",
      monthlyAvgInfo:
        "Média dos totais mensais de despesas. Contam apenas os meses com despesas. No ano atual, contam apenas os meses até o mês atual.",
      savingsRateInfo:
        "Saldo dividido pela receita do mesmo período. No ano atual, o período vai de janeiro até o mês atual. Nenhum valor aparece quando a receita é zero ou menor.",
      ytdBalanceInfo:
        "Receitas mais despesas de janeiro até o mês atual. As despesas são negativas.",
      historicalBalanceInfo:
        "Receitas mais despesas do ano registrado completo. As despesas são negativas.",
      plannedBalanceInfo:
        "Receitas mais despesas do ano planejado completo. As despesas são negativas.",
      projectedYearEnd: "Projeção Fim de Ano",
      projectedYearEndInfo:
        "Projeção ingênua de fim de ano: extrapola a média mensal dos meses preenchidos para os 12 meses do ano. Pressupõe que o resto do ano se parece com os meses observados até agora. Some-se quando os 12 meses estão preenchidos.",
    },
    tags: {
      title: "Etiquetas",
      addPlaceholder: "Nova etiqueta...",
      addLabel: "Adicionar etiqueta",
      removeLabel: "Remover etiqueta {tag}",
      untagged: "Sem etiqueta",
      editFor: "Editar etiquetas da estrutura de {item}",
      addTo: "Adicionar etiqueta a {item}",
      removeFrom: "Remover {tag} de {item}",
      addStructure: "Etiquetar…",
      info: "Etiquetas que você pode adicionar a grupos, categorias e itens na tabela anual. Os gráficos de etiquetas usam essas etiquetas.",
      structureInfo:
        "As etiquetas agrupam linhas nos gráficos de etiquetas. Uma etiqueta em um grupo ou categoria inclui todas as suas linhas. As etiquetas não alteram os totais.",
    },
    chartSummary: "Detalhamento de {tag}: {details}",
    tagHealth: {
      "dividend-tag-migration-target-missing":
        "Não foi possível reatribuir {legacyTag} com segurança porque {targetItem} não está disponível. A transação foi mantida sem alterações.",
      "dividend-tag-migration-fx-unavailable":
        "Não foi possível reatribuir {legacyTag} a {targetItem} com segurança porque a conversão datada de {currency} não está disponível. A transação e o valor manual foram mantidos.",
      "dividend-tag-migration-arithmetic-unavailable":
        "Não foi possível reatribuir {legacyTag} a {targetItem} com segurança porque o total convertido excede o intervalo numérico suportado. A transação e o valor manual foram mantidos.",
      "dividend-tag-migration-manual-mismatch":
        "{legacyTag} foi reatribuída a {targetItem}, mas {transactionAmount} não corresponde ao valor manual {manualAmount}. Ambos foram mantidos.",
    },
    decimalPlaces: "Casas Decimais",
    decimalPlacesInfo:
      "Número de casas decimais nos valores do orçamento. Isso altera apenas a exibição.",
    unsavedChanges: "Alterações não salvas",
    persistenceFailed:
      "Falha ao salvar. Mantenha esta aba aberta, libere o armazenamento local e tente novamente.",
    persistenceTooLarge:
      "Falha ao salvar porque este orçamento é grande demais para o armazenamento local. Mantenha esta aba aberta, reduza-o e tente novamente.",
    saveBlockedCurrency:
      "Salvamento bloqueado: outra réplica usa uma moeda base diferente enquanto há valores implícitos. Recarregue e concilie a moeda antes de salvar.",
    saveBlockedValidation: "Salvamento bloqueado por {path}. Revise esse campo e tente novamente.",
    saveBlockedDeletion:
      "O salvamento foi interrompido porque uma exclusão antiga tem histórico ambíguo. Seu rascunho não foi alterado. Exporte-o antes de recarregar e confira as diferenças com o orçamento salvo.",
    groupTypeRepair: {
      title: "Classificação dos grupos",
      needed: "{count} grupo(s) precisam de classificação antes de salvar.",
      review: "Revisar tipos de grupo",
      close: "Fechar revisão",
      explanation:
        "Escolha receita, despesa ou discricionária para cada grupo. Isso define o cálculo dos totais. Os valores históricos mantêm sua magnitude; o sinal segue o tipo escolhido. Nada é salvo até você selecionar Salvar.",
      saveBlocked:
        "Classifique os grupos listados abaixo antes de salvar. As transações importadas e outras alterações continuam neste rascunho.",
      complete: "Todos os grupos classificados. Salve para manter as alterações.",
    },
    orphanedTagsWarning: "Transações mensais referenciam itens que não existem na estrutura anual",
    retainedValuesWarning:
      "A estrutura excluída ainda possui valores retidos para: {items}. Esses valores não entram nos totais, mas mantêm a moeda base bloqueada.",
    clearRetainedValues: "LIMPAR VALORES RETIDOS",
    clearRetainedConfirm: "Limpar permanentemente esses valores retidos?",
    retainedValuesCleared: "Valores retidos limpos. Salve para persistir este reparo.",
    noData: "Sem dados de orçamento. Importe do JSON ou crie um novo ano.",
    doubleClickHint: "Clique duplo para editar",
    validation: {
      title: "Os totais ficam indisponíveis até corrigir estes problemas:",
    },
  },

  tabVisibility: {
    title: "Abas Visíveis",
    showAll: "Mostrar todas",
  },
  pluginSections: {
    unavailable: "Indisponível",
    unsupportedSection: "Este tipo de seção não é suportado.",
    showDetails: "Mostrar detalhes",
    hideDetails: "Ocultar detalhes",
    previousPage: "Linhas anteriores",
    nextPage: "Próximas linhas",
    rowRange: "Linhas {from} a {to} de {total}",
    download: "Baixar",
    copy: "Copiar",
    copied: "Copiado",
    copyFailed: "Não foi possível copiar o texto.",
    downloadTooLarge: "Este arquivo tem mais de 5 MB. Ele não está disponível.",
    sourceUnavailable: "O visualizador da fonte não está disponível neste app.",
    save: "Salvar",
    removeOverride: "Remover substituição",
    overridden: "Substituição",
    addRow: "Adicionar linha",
    removeRow: "Remover linha",
    line: "Linha",
    difference: "Diferença",
    noticeInfo: "Informação",
    noticeWarning: "Aviso",
    noticeError: "Erro",
    invalidValue: "Digite um número como 1234,56.",
    valueBetween: "Digite um número de {minimum} a {maximum}.",
    valueAtLeast: "Digite um número igual ou maior que {minimum}.",
    valueAtMost: "Digite um número igual ou menor que {maximum}.",
  },
};
