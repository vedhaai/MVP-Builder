// Preview environment, deployed into ONE resource group by .github/workflows/preview.yml.
// Run in stages: first with no images (registry, database, environment), then with the API image,
// then with both images. Nothing here assigns roles, so the deploy identity only needs Contributor.
//
// NOTE: written from the Azure resource reference and not yet exercised against a real subscription.

param name string
param location string = resourceGroup().location

@secure()
param dbPassword string

param apiImage string = ''
param webImage string = ''

var suffix = uniqueString(resourceGroup().id)
var dbName = 'app'
var dbAdmin = 'appadmin'

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-${name}-${suffix}'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource acr 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: take('acr${replace(name, '-', '')}${suffix}', 50)
  location: location
  sku: { name: 'Basic' }
  properties: { adminUserEnabled: true }
}

resource env 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'cae-${name}'
  location: location
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
  }
}

resource pg 'Microsoft.DBforPostgreSQL/flexibleServers@2023-12-01-preview' = {
  name: 'psql-${name}-${suffix}'
  location: location
  sku: {
    name: 'Standard_B1ms'
    tier: 'Burstable'
  }
  properties: {
    version: '16'
    administratorLogin: dbAdmin
    administratorLoginPassword: dbPassword
    storage: { storageSizeGB: 32 }
    highAvailability: { mode: 'Disabled' }
    network: { publicNetworkAccess: 'Enabled' }
  }
}

resource allowAzure 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2023-12-01-preview' = {
  parent: pg
  name: 'AllowAzureServices'
  properties: {
    startIpAddress: '0.0.0.0'
    endIpAddress: '0.0.0.0'
  }
}

resource db 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2023-12-01-preview' = {
  parent: pg
  name: dbName
}

var databaseUrl = 'postgres://${dbAdmin}:${dbPassword}@${pg.properties.fullyQualifiedDomainName}:5432/${dbName}?sslmode=require'

// Derived from the per-run database password, which is never stored: unguessable and different each run.
var secretKey = '${uniqueString(dbPassword, 'a')}${uniqueString(dbPassword, 'b')}${uniqueString(dbPassword, 'c')}${uniqueString(dbPassword, 'd')}'

var registry = [
  {
    server: acr.properties.loginServer
    username: acr.listCredentials().username
    passwordSecretRef: 'registry-password'
  }
]

resource api 'Microsoft.App/containerApps@2024-03-01' = if (!empty(apiImage)) {
  name: 'api'
  location: location
  properties: {
    managedEnvironmentId: env.id
    configuration: {
      ingress: {
        external: true
        targetPort: 4000
        transport: 'auto'
      }
      registries: registry
      secrets: [
        { name: 'registry-password', value: acr.listCredentials().passwords[0].value }
        { name: 'database-url', value: databaseUrl }
        { name: 'secret-key', value: secretKey }
      ]
    }
    template: {
      containers: [
        {
          name: 'api'
          image: apiImage
          env: [
            { name: 'DATABASE_URL', secretRef: 'database-url' }
            { name: 'SECRET_KEY', secretRef: 'secret-key' }
            { name: 'DJANGO_ENV', value: 'production' }
            // the web container proxies to the API's own address, so any host is accepted in the preview
            { name: 'ALLOWED_HOSTS', value: '*' }
            { name: 'PORT', value: '4000' }
          ]
          resources: { cpu: json('0.5'), memory: '1Gi' }
        }
      ]
      scale: { minReplicas: 0, maxReplicas: 2 }
    }
  }
  dependsOn: [ db ]
}

resource web 'Microsoft.App/containerApps@2024-03-01' = if (!empty(webImage)) {
  name: 'web'
  location: location
  properties: {
    managedEnvironmentId: env.id
    configuration: {
      ingress: {
        external: true
        targetPort: 3000
        transport: 'auto'
      }
      registries: registry
      secrets: [
        { name: 'registry-password', value: acr.listCredentials().passwords[0].value }
      ]
    }
    template: {
      containers: [
        {
          name: 'web'
          image: webImage
          env: [
            { name: 'API_URL', value: !empty(apiImage) ? 'https://${api.properties.configuration.ingress.fqdn}' : '' }
          ]
          resources: { cpu: json('0.5'), memory: '1Gi' }
        }
      ]
      scale: { minReplicas: 0, maxReplicas: 2 }
    }
  }
}

output acrName string = acr.name
output acrLoginServer string = acr.properties.loginServer
output apiFqdn string = !empty(apiImage) ? api.properties.configuration.ingress.fqdn : ''
output webFqdn string = !empty(webImage) ? web.properties.configuration.ingress.fqdn : ''
