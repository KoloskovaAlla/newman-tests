import { TestRunsApi, TestRunsApiApiKeys, AutoTestsApi, AutoTestsApiApiKeys } from 'testit-api-client';
import { readFileSync } from 'fs';

const config = {
    testItUrl: 'https://team-srrx.testit.software',
    token: 'V0tCYURMZjBhNWNnUHpCOVhW',
    projectId: '01990ad4-0c23-77d9-8b67-7d71ba2dd99f',
    configurationId: '01990ad4-0c31-7df0-be83-3046e37c9f58'
};

// Функция для загрузки результатов батчами
async function uploadResultsInBatches(testRunsApi, testRunId, autoTestResults, batchSize = 5) {
    console.log(`Загрузка ${autoTestResults.length} результатов батчами по ${batchSize}...`);
    
    let successfulBatches = 0;
    let failedBatches = 0;
    
    for (let i = 0; i < autoTestResults.length; i += batchSize) {
        const batch = autoTestResults.slice(i, i + batchSize);
        const batchNumber = Math.floor(i/batchSize) + 1;
        const totalBatches = Math.ceil(autoTestResults.length/batchSize);
        
        console.log(`Загрузка батча ${batchNumber}/${totalBatches} (${batch.length} результатов)...`);
        
        try {
            await testRunsApi.setAutoTestResultsForTestRun(testRunId, batch);
            console.log(`Батч ${batchNumber} загружен успешно`);
            successfulBatches++;
        } catch (error) {
            console.error(`Ошибка загрузки батча ${batchNumber}:`, error.message);
            if (error.response && error.response.body) {
                console.error('HTTP статус:', error.response.statusCode);
                console.error('Ответ сервера:', JSON.stringify(error.response.body, null, 2));
            }
            failedBatches++;
            throw error; // Прерываем выполнение при ошибке
        }
        
        // Небольшая задержка между батчами для снижения нагрузки на сервер
        if (i + batchSize < autoTestResults.length) {
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
    }
    
    console.log(`Загрузка завершена: ${successfulBatches} успешных, ${failedBatches} неудачных батчей`);
}

async function uploadNewmanResults(newmanJsonPath, testRunName) {
    try {
        // Инициализация API клиентов
        const testRunsApi = new TestRunsApi(config.testItUrl);
        testRunsApi.setApiKey(
            TestRunsApiApiKeys['Bearer or PrivateToken'],
            `PrivateToken ${config.token}`
        );

        const autoTestsApi = new AutoTestsApi(config.testItUrl);
        autoTestsApi.setApiKey(
            AutoTestsApiApiKeys['Bearer or PrivateToken'],
            `PrivateToken ${config.token}`
        );

        // Читаем Newman JSON
        console.log('Чтение результатов Newman...');
        const newmanData = JSON.parse(readFileSync(newmanJsonPath, 'utf8'));
        
        // Создаем тест-ран
        console.log('Создание тест-рана...');
        const testRunRequest = {
            //то, что будет выводиться как название тест-рана в Test IT
            name: testRunName || `Test of - ${new Date().toLocaleString()}`,
            projectId: config.projectId
        };
        const testRunResponse = await testRunsApi.createEmpty(testRunRequest);
        const testRunId = testRunResponse.body.id;
        console.log(`Тест-ран создан: ${testRunId}`);

        const autoTestResults = [];

        // Обрабатываем каждую итерацию
        for (let executionIndex = 0; executionIndex < newmanData.run.executions.length; executionIndex++) {
            const execution = newmanData.run.executions[executionIndex];
            console.log(`Найдена итерация: ${execution.item.name}`);
            console.log(`Статус ответа: ${execution.response.code}`);
            console.log(`Время ответа: ${execution.response.responseTime}ms`);

            // Создаем шаги для каждой проверки (assertion)
            const steps = [];
            
            // Добавляем основной шаг для HTTP запроса
            steps.push({
                title: 'HTTP Request',
                description: `${execution.request.method} ${execution.request.url.protocol}://${execution.request.url.host.join('.')}`
            });

            // Добавляем шаг для каждой проверки
            if (execution.assertions && execution.assertions.length > 0) {
                execution.assertions.forEach((assertion, index) => {
                    steps.push({
                        title: assertion.assertion,
                        description: `Проверка ${index + 1}: ${assertion.assertion}${assertion.skipped ? ' (пропущена)' : ''}`
                    });
                });
            }

            console.log(`Найдено проверок: ${execution.assertions ? execution.assertions.length : 0}`);

            // Определяем результат (нет ошибок = Passed)
            const hasFailures = newmanData.run.failures.length > 0;
            const outcome = hasFailures ? 'Failed' : 'Passed';

            // Создаем результат автотеста
            const endTime = new Date();
            const startTime = new Date(endTime.getTime() - execution.response.responseTime);

            // Массив результатов - по одному на каждую assertion
            for (const [index, assertion] of execution.assertions.entries()) {
                const externalId = `newman-${execution.item.name.replace(/\s+/g, '-')}-assertion-${index}-${executionIndex}-${Date.now()}`;
                
                // 1. Создаем автотест
                const autoTest = {
                    externalId: externalId,
                    name: `${assertion.assertion} (Итерация ${executionIndex + 1})`,
                    projectId: config.projectId,
                    description: `Newman assertion: ${assertion.assertion}`,
                    steps: [{ title: 'Assertion Check', description: assertion.assertion }]
                };
                
                console.log(`Создание автотеста для: ${assertion.assertion}`);
                await autoTestsApi.createAutoTest(autoTest);
                
                // 2. Создаем результат с оптимизированными traces
                const assertionResult = {
                    configurationId: config.configurationId,
                    autoTestExternalId: externalId,
                    outcome: assertion.error ? 'Failed' : 'Passed',
                    duration: execution.response.responseTime,
                    message: `${assertion.assertion} - ${assertion.error ? 'FAILED' : 'PASSED'}${assertion.error ? `\nОшибка: ${assertion.error.message}` : ''}`,
                    traces: JSON.stringify({
                        method: execution.request.method,
                        url: `${execution.request.url?.protocol}://${execution.request.url?.host?.join('.')}${execution.request.url?.path?.join('/') || ''}`,
                        status: execution.response.code,
                        responseTime: execution.response.responseTime,
                        assertion: assertion.assertion,
                        error: assertion.error?.message || null,
                        iteration: executionIndex + 1
                    }, null, 0), // Убираем форматирование для экономии места
                    startedOn: startTime,
                    completedOn: endTime
                };
                
                autoTestResults.push(assertionResult);
            }
        }
        
        // В конце - загружаем результаты батчами
        console.log('Загрузка результатов...');
        await uploadResultsInBatches(testRunsApi, testRunId, autoTestResults, 5);

        console.log(`Результат загружен: ${outcome}`);
        console.log(`Готово! Тест-ран "${testRunName}" с результатом создан в Test IT`);
        return testRunId;

    } catch (error) {
        console.error('Ошибка:', error.message);
        if (error.response && error.response.body) {
            console.error('HTTP статус:', error.response.statusCode);
            console.error('Ответ сервера:', JSON.stringify(error.response.body, null, 2));
        }
        throw error;
    }
}

// Запуск
const newmanJsonFile = process.argv[2];
const testRunName = process.argv[3];

if (!newmanJsonFile) {
    console.log('Использование: node newman-to-testit.js <newman-json-file> [test-run-name]');
    console.log('Пример: node newman-to-testit.js results/test-resultsCat.json "Cat Login Test"');
    process.exit(1);
}

uploadNewmanResults(newmanJsonFile, testRunName);
