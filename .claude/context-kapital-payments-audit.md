# Контекст: аудит оплаты Kapital TXPG

Источник: Notion-копия документации банка (https://brawny-airport-7ca.notion.site/Kapital-bank-E-commerce-API-Documentation-6dd6a228c40644e3bef034bca7845e3c), выгружена 2026-12-03.

## Наблюдения на тестовом шлюзе, которых нет в документации
- Время (`createTime`, `regTime`, `finishTime`) отдаётся в UTC, формат `YYYY-MM-DD HH:mm:ss`.
- У `FullyPaid` нет `finishTime`; время оплаты есть только в `trans[].regTime` (Purchase).
- `Declined` — финальный; `finishTime` появляется ~через 10 мин, когда закрывается сессия HPP.
- Брошенный заказ становится `Expired` через 10 мин после создания (`consumerTo`=600 с).
- Частичный Refund даёт статус `PartPaid`, полный — `Refunded`; Refund завершённого заказа → 400 `InvalidOrderState` «Order is completed».
- Кнопка «Отменить» на HPP → статус `Cancelled` (два l).
- Неверный логин: GET → 500 `ServiceError` (`ApeError.QueryAppError.InvalidLogin`), POST /order → 400 `InvalidLogin`.
- Банк принимает заказ с суммой 0; транзакция Purchase на 0 одобряется (pmo 1), но заказ остаётся `Preparing`.
- HPP закрыт Cloudflare от headless-браузеров.

## Документация (выгрузка)

# Kapital bank E-commerce API Documentation

### Description
This documentation is intended for Kapital Bank clients for integration into the e-commerce system

### Base URL
Test Environment:
`https://txpgtst.kapitalbank.az/api`
Production Environment:
`https://e-commerce.kapitalbank.az/api`

### Authentication
All operations require BasicAuth-formatted header for authentication. This header contains the merchant's username and password, which are encoded in base64. This is a more secure way to authenticate merchants, as it prevents the username and password from being sent in plain text.
More information about BasicAuth :
https://www.twilio.com/docs/glossary/what-is-basic-authentication (https://www.twilio.com/docs/glossary/what-is-basic-authentication)
BasicAuth in PostMan
https://learning.postman.com/docs/sending-requests/authorization/authorization-types/ (https://learning.postman.com/docs/sending-requests/authorization/authorization-types/)
Java : https://www.baeldung.com/java-httpclient-basic-auth (https://www.baeldung.com/java-httpclient-basic-auth)
ASP.NET : https://code-maze.com/aspnetcore-basic-authentication-with-httpclient/ (https://code-maze.com/aspnetcore-basic-authentication-with-httpclient/)
Php : https://www.gavsblog.com/blog/how-to-use-basic-authentication-with-php-curl (https://www.gavsblog.com/blog/how-to-use-basic-authentication-with-php-curl)
NodeJS : https://www.geeksforgeeks.org/basic-authentication-in-node-js-using-http-header/ (https://www.geeksforgeeks.org/basic-authentication-in-node-js-using-http-header/)

#### Basic Auth test credentials
Username: TerminalSys/kapital
Password: kapital123

### Operation Flow

#### Transaction flow (Common payment)
1. Send create order request (Order_SMS). If success response go to step 2
1. Redirect to URL with values from Create Order response (point 1): Url Sample: 
  {{order.hppUrl}}/flex?id={{order.id}}&password={{order.password}}
1. Redirect client with several (described below) transaction fields to redirect (callback ) url after transaction completion on PC (Processing center side). Transaction flow completed.Callback url sample:{{callback.url}}?ID=1234&STATUS=FullyPaid
  Note that STATUS parameter value can be temporary. So you have to verify transaction status using a Transaction details request.

#### Preauthorization Transaction flow (Preauthorization + Clearing)
1. Send create order request (Order_DMS). If success response go to step 2
1. Redirect to URL with values from Create Order response (point 1): Url Sample: 
  {{order.hppUrl}}/flex?id={{order.id}}&password={{order.password}}
1. Redirect client with several (described below) transaction fields to redirect (callback ) url after transaction completion on PC (Processing center side). preauthorization first step completed and amount will be in hold. 
1. When the service or product has been provided, you need to send a Execution Transaction Clearing request (Second step of preauthorization transaction). Transaction flow is completed

#### Recurrent payment flow (no cvv2 and no 3d checks)
1. Send recurrent payment create order (Recurring) request. If success response go to step 2
1. Send Set Source Token request. If success response go to step 3
1. Send Execute transaction (Purchase with saved card). If success response, transaction completed

#### Order Credit Transaction flow (Send funds to card)
1. Send recurrent payment create order (Order Credit Transaction) request. If success response go to step 2
1. Send Set Destination Token request. If success response go to step 3
1. Send Execute Transaction request (Execute Credit Operation). If success response, transaction completed

### Test card data
| PAN: 4169741330151778        ExpDate: 11/26 CVV: 119 | PAN: 5239151747183468 ExpDate: 11/24 CVV2: 292 |
---

### Create Order

#### URI
`POST /order`
This endpoint allows you to create a new order.

#### Request
Returns a JSON object with the following properties:
- `typeRid`: Type of the order. List of order types
  - Order_SMS: For purchase operations
  - Order_DMS: For Preauthorization operations
  - Order_REC: For recurring Purchase operations (transactions with saved card)
  - DMSN3D: For recurring Preauthorization operations (transactions with saved card)
  - OCT: For Account-to-Card operations (Order Credit Transaction)
- `amount`: The amount associated with the order.
- `currency`: The currency used for the order.
- `language`: The language preference for the order.
- `description`: A brief description or comment about the order.
  - For Installment operations you must to send taksit month in description filed in this  format:`TAKSIT=6`
- `hppRedirectUrl`: The URL to redirect to after finishing operation.
- `hppCofCapturePurposes`: An array containing the purpose of capturing the Card-on-File (COF) for the order in Payment page (Card Save). Use all 3 data when saving.
- `aut`: Used with hppCofCapturePurpose. When specifying this parameter, the checkbox to save the card on the payment page will always be true
- `srcToken.storedId`: this parameter used to establish a payment token (Saved Card)

#### Response
- `id`: The unique identifier for the order.
- `hppUrl`: The URL for accessing the Hosted Payment Page (HPP) associated with the order.
- `password`: A password or authentication token associated with the order.
- `status`: The current status of the order, which could be "Preparing" or any other status.
- `cvv2AuthStatus`: CVV2 authentication requirement for the order.
- `secret`: A secret or additional security information associated with the order.

#### Example
Request:
```JSON
{
	"order": {
	  "typeRid":"Order_SMS",
    "amount":"1",
    "currency":"AZN",
    "language": "az",
    "title": "Othub",
    "description": "Testdesc",
    "initiationEnvKind":"Browser",
    "hppRedirectUrl":"http://txpgtst.kapitalbank.az",
	  "hppCofCapturePurposes": [
			"UnspecifiedMit",
      "Cit",
      "Recurring"
		],
		"aut":{
			"purpose": "AddCard"
		},
		"srcToken": {
		  "storedId": 1234
		}
	}
}
```
Simple purchase request:
```JSON
{
	"order": {
	  "typeRid":"Order_SMS",
		"amount":"1",
    "currency":"AZN",
    "language": "az",
    "title": "Othub",
    "description": "Testdesc",
    "hppRedirectUrl":"http://txpgtst.kapitalbank.az"
  }
}
```
Simple preauthorization request:
```JSON
{
	"order": {
	  "typeRid":"Order_DMS",
		"amount":"1",
    "currency":"AZN",
    "language": "az",
    "title": "Othub",
    "description": "Testdesc",
    "hppRedirectUrl":"http://txpgtst.kapitalbank.az"
  }
}
```
Account-to-Card (OCT):
```JSON
{
	"order": {
	  "typeRid":"OCT",
		"amount":"1",
    "currency":"AZN",
    "language": "az",
    "title": "Othub",
    "description": "Testdesc"
  }
}
```
Installment (Taksit) request:
```JSON
{
    "order": {
        "typeRid":"Order_SMS",
        "amount":"1.0",
        "currency":"AZN",
        "language": "az",
        "description": "TAKSIT=3",
        "hppRedirectUrl":"http://txpgtst.kapitalbank.az"
    }
}
```
Response:
```JSON
{
  "order": {
    "id": 4595,
    "hppUrl": "https://txpgtst.kapitalbank.az/flex",
    "password": "8xjpd1ejxdma",
    "status": "Preparing",
    "cvv2AuthStatus": "Required",
    "secret": "312866"
  }
}

```
---

### Set Source Token
This request used to establish a payment token

#### URI
`POST /order/{ID}/set-src-token?password={{orderPassword}}`

#### With Stored ID

#### Request
- `order.initiationEnvKind`: Indicates the environment kind of the order initiation, specified as "Server" (For MIT/Recurring operations) and "Browser" (For CIT operations).
- `token.storedId:` Identifier of the saved card.

#### Example
Request:
```JSON
{
   "order":{
        "initiationEnvKind":"Server"
    },
   "token": {
        "storedId": 5125
   }
}
```
Response:
```JSON
{
    "order": {
        "status": "Preparing",
        "cvv2AuthStatus": "IneligibleOrder",
        "tdsV1AuthStatus": "IneligibleOrder",
        "tdsV2AuthStatus": "IneligibleOrder",
        "otpAutStatus": "IneligibleOrder",
        "srcToken": {
            "id": 6298,
            "paymentMethod": "Card",
            "role": "Src",
            "status": "Active",
            "regTime": "2024-08-09 15:03:26",
            "displayName": "416974******1778",
            "card": {
                "expiration": "1125",
                "brand": "Visa"
            }
        }
    }
}
```
---

### Set Destination Token
This request is used to set destination card in Card Transfer flow

#### URI
`POST /order/{ID}/set-dst-token?password={{orderPassword}}`

#### Request
- `token.card.panBlock.data:` Card Pan.

#### Example
Request
```JSON
{
    "token": {
        "card": {
            "panBlock": {
                "data": "4169741330151778"
            }, 
            "entryMode": "ECommerce"
        }
    }
}

```
Response
```JSON
{
    "order": {
        "status": "Preparing",
        "dstToken": {
            "id": 7046,
            "paymentMethod": "Card",
            "role": "Dst",
            "status": "Active",
            "regTime": "2024-08-19 16:22:34",
            "displayName": "416974******1778",
            "card": {
                "brand": "Visa"
            }
        }
    }
}
```
---

### Execution Transaction
This request Is used for finalizing transaction

#### URI
`POST /order/{ID}/exec-tran`

#### Request
- `phase` indicator of transaction phase. phase examples:
  - Single. For one step operations (Standart Purchase)
  - Auth. For first step of preauthorization transaction. Must used with authorizationKind
  - Clearing. For the second step of preauthorization transaction.
- `type` Type of the operation. types example:
  - Credit. For Account-to-Card transaction
  - Refund. For send money for transaction back.
- `amount`The amount to be authorized for the transaction. If it is not specified, amount will be used from Create Order Request
- `authorizationKind`  Must be used with Auth phase in preauthorization transaction
- `conditions.cofUsage` Indicator of recurring transaction.
```JSON
{  
    "tran":{
        "phase":"Auth",
        "type":"Credit",
        "amount":"1.00",
        "authorizationKind": "Preliminary",
        "conditions":{
            "cofUsage":"Recurring"
        }
    }
}
```

#### Example
Request
Clearing (Second step of preathorization transaction):
```JSON
{
    "tran":{
        "phase":"Clearing",
        "amount":"1.00"
    }
}
```
Purchase with saved card:
```JSON
{
    "tran":{
        "phase":"Single",
        "conditions":{
            "cofUsage":"Recurring"
        }
    }
}
```
Preauthorization with saved card:
```JSON
{
    "tran":{
        "phase":"Auth",
        "authorizationKind": "Preliminary",
        "conditions":{
            "cofUsage":"Recurring"
        }
    }
}
```
Account-to-Card (OCT)
```JSON
{
    "tran":{
        "phase":"Single",
        "type":"Credit"
    }
}
```
Response
Successful response
```JSON
{
  "tran": {
    "approvalCode": "053703",
    "match": {
      "tranActionId": "240422-13060545-000oed=",
      "ridByPmo": "17302955"
    },
    "pmoResultCode": "1"
  }
}
```
Response with an error
```JSON
{
    "errorCode": "PmoDecline",
    "errorDescription": "Transaction declined by PMO: Auth Response: 52 - Card not found for MBR calculation. PAN=416974******1778, ExpDate from Track2 (YYMM)=2511",
    "errorDetails": {
        "declineReason": "SrcCardInvalid",
        "match": {
            "ridByPmo": "17947770"
        },
        "pmoResultCode": "52",
        "pmoDeclineDesc": "Card not found for MBR calculation. PAN=416974******1778, ExpDate from Track2 (YYMM)=2511"
    }
}
```

#### Refund
This transaction is used for returning money back for the operation. Request example is the same as Execute Transaction request with te same URI
```JSON
{
    "tran":{
        "phase":"Single",
        "amount":"2.00",
        "type": "Refund"
    }
}
```

### Reversal
This request used to cancel operation during the day

#### URI
`POST /order/{ID}/exec-tran`

#### Request
Request is the same as Execute Transaction request, but with the different params
- `phase` indicator of transaction phase. phase examples:
  - Single. For one step operations (Standart Purchase)
  - Auth. For first step of preauthorization transaction. Must used with authorizationKind
  - Clearing. For the second step of preauthorization transaction.
- `voidKind` Indicator of Revesal operation. Reversal types:
  - Full. Using for returning full amount of transaction
  - Partial. used to return funds that are less than the original amount. Can be used once
- `amount`The amount to be returned for the transaction. Must be used, when you want to use Partial reversal.
```JSON
{
    "tran":{
        "phase":"Single",
        "amount":"1.00",
        "voidKind": "Partial"
    }
}
```

#### Example
Request
Full reversal after purchase
```JSON
{
    "tran":{
        "phase":"Single",
        "voidKind": "Full"
    }
}
```
Partial reversal after purchase
```JSON
{
    "tran":{
        "phase":"Single",
        "amount":"1.00",
        "voidKind": "Partial"
    }
}
```
Full reversal after preauthorization (after First step)
```JSON
{
    "tran":{
        "phase":"Auth",
        "voidKind": "Full"
    }
}
```
Full reversal after preauthorization clearing (after second step)
```JSON
{
    "tran":{
        "phase":"Clearing",
        "voidKind": "Full"
    }
}
```

### Get Order Details
This request used for getting information about operation

#### URI
`GET /order/{ID}`

#### Request
You can add parameters in URI for getting additional information
PARAMS
- `tranDetailLevel=2`: This param add all information about transaction
- `tokenDetailLevel=2`: This param add all information about payment token or card
- `orderDetailLevel=2`: This param add all information about order.

#### Example
Request
`https://txpgtst.kapitalbank.az/api/order/1111/?&tranDetailLevel=2&tokenDetailLevel=2&orderDetailLevel=2`
Response
Simple response without params
```JSON
{
  "order": {
    "id": 5531,
    "typeRid": "Order_SMS",
    "status": "Refunded",
    "prevStatus": "FullyPaid",
    "lastStatusLogin": "E1010",
    "amount": 1,
    "currency": "AZN",
    "createTime": "2024-06-12 15:38:23",
    "finishTime": "2024-06-12 15:39:17",
    "title": "Othub",
    "type": {
      "title": "Single message"
    }
  }
}
```
Detailed response with all three params
```JSON
{
  "order": {
    "id": 5531,
    "hppUrl": "https://txpgtst.kapitalbank.az/flex",
    "hppRedirectUrl": "http://txpgtst.kapitalbank.az",
    "password": "1a06f5aj3yhqr",
    "status": "Refunded",
    "prevStatus": "FullyPaid",
    "lastStatusLogin": "E1010",
    "amount": 1,
    "currency": "AZN",
    "terminal": {
      "id": 41,
      "rid": "E1000010",
      "title": "E1000010",
      "mcc": 3011,
      "status": "Active"
    },
    "srcAmount": 1,
    "srcAmountFull": 1,
    "srcCurrency": "AZN",
    "dstAmount": 1,
    "dstCurrency": "AZN",
    "createTime": "2024-06-12 15:38:23",
    "finishTime": "2024-06-12 15:39:17",
    "trans": [
      {
        "approvalCode": "047347",
        "actionId": "240612-11385786-000tn5=",
        "orderId": 5531,
        "terminalId": 41,
        "merchantId": 101,
        "billingStatus": "Normal",
        "isReversal": false,
        "ridByAcquirer": "17579346",
        "ridByPmo": "17579346",
        "regTime": "2024-06-12 15:38:57",
        "clearAmount": 1,
        "clearCcy": "AZN",
        "amount": 1,
        "currency": "AZN",
        "description": "Purchase",
        "phase": "Single",
        "type": "Purchase",
        "pmoResultCode": "1"
      },
      {
        "approvalCode": "963348",
        "actionId": "240612-11391689-000tn7=",
        "orderId": 5531,
        "terminalId": 41,
        "merchantId": 101,
        "billingStatus": "Normal",
        "isReversal": false,
        "ridByAcquirer": "17579348",
        "ridByPmo": "17579348",
        "regTime": "2024-06-12 15:39:16",
        "clearAmount": -1,
        "clearCcy": "AZN",
        "amount": 1,
        "currency": "AZN",
        "description": "Refund",
        "phase": "Single",
        "type": "Refund",
        "pmoResultCode": "1"
      }
    ],
    "cvv2AuthStatus": "Provided",
    "tdsV1AuthStatus": "IneligibleOrder",
    "tdsV2AuthStatus": "Verified",
    "tdsServerUrl": "http://172.21.14.67:1341",
    "authorizedChargeAmount": 1,
    "clearedChargeAmount": 1,
    "clearedRefundAmount": 1,
    "title": "Othub",
    "description": "Testdesc",
    "language": "az",
    "srcToken": {
      "id": 4833,
      "paymentMethod": "Card",
      "role": "Src",
      "status": "Active",
      "regTime": "2024-06-12 15:38:28",
      "entryMode": "ECommerce",
      "displayName": "416974******1778",
      "owner": {},
      "card": {
        "authentication": {
          "needCvv2": false,
          "needTds": false,
          "tranId": "a3b35fe8-e245-4a3e-ba01-e250a4ac20ad",
          "tdsDsTranId": "c087b446-192b-48fb-b78f-2c4bb53ac26c",
          "timestamp": "2024-06-12 11:38:23",
          "tdsProtocolVer": "2.2.0",
          "cryptType": "Tds",
          "cryptVal": "AJkBA0KTRAAAAABklEFkdQAAAAA=",
          "eci": "05",
          "tdsARes": "{\"threeDSServerTransID\":\"a3b35fe8-e245-4a3e-ba01-e250a4ac20ad\",\"acsTransID\":\"6663aebe-7f7a-4f34-be7f-bdb9731c1adf\",\"dsTransID\":\"c087b446-192b-48fb-b78f-2c4bb53ac26c\",\"messageType\":\"ARes\",\"messageVersion\":\"2.2.0\",\"messageExtension\":[{\"name\":\"MesExt2\",\"id\":\"ID2\",\"criticalityIndicator\":false,\"data\":{\"valueOne\":\"value\"}}],\"dsReferenceNumber\":\"DSRefNumVISA\",\"acsReferenceNumber\":\"3DS_LOA_ACS_COPL_020100_00081\",\"acsOperatorID\":\"ACS-V210-KAPITAL-BANK-78858\",\"authenticationValue\":\"AJ************************A=\",\"eci\":\"05\",\"transStatus\":\"Y\",\"transStatusReason\":\"17\"}"
        },
        "expiration": "1126",
        "brand": "Visa",
        "issuerRid": "4"
      }
    },
    "merchant": {
      "id": 101,
      "rid": "E1000010",
      "title": "E1000010",
      "businessAddress": {
        "country": "AZE",
        "countryA2": "AZ",
        "countryN3": 31
      },
      "trustConsumerPhone": false
    },
    "initiationEnvKind": "Server",
    "type": {
      "allowVoid": true,
      "hppTranPhase": "Single",
      "secretLength": 6,
      "title": "Single message",
      "rid": "Order_SMS",
      "paymentMethods": [
        "Card"
      ],
      "cardBrands": [
        "Visa",
        "Mastercard"
      ],
      "allowTdsAttempt": false,
      "allowTdsCant": false,
      "allowTdsChallenged": false,
      "allowSurcharge": false,
      "allowTranTypes": [
        "Purchase",
        "Refund",
        "CheckToken"
      ],
      "allowTranPhases": [
        "Single",
        "Prepare"
      ],
      "allowAuthKinds": [
        "Final",
        "Undefined"
      ],
      "allowCofStoreUsages": [
        "Cit",
        "PartialShipment",
        "Instalment",
        "Recurring",
        "UnspecifiedMit",
        "DelayedCharge"
      ],
      "orderClass": "Sale",
      "allowCVV2": true
    },
    "hppCofCapturePurposes": [
      "UnspecifiedMit"
    ],
    "custAttrs": [],
    "reportPubs": {}
  }
}
```
Detailed response with information about saved card (storedTokens.id)
```JSON
{
  "order": {
    "id": 10947,
    "hppUrl": "https://txpgtst.kapitalbank.az/flex",
    "hppRedirectUrl": "http://txpgtst.kapitalbank.az",
    "password": "mzvjai9qsj8x",
    "status": "FullyPaid",
    "prevStatus": "Preparing",
    "lastStatusLogin": "E1010",
    "amount": 5,
    "currency": "AZN",
    "terminal": {
      "id": 41,
      "rid": "E1000010",
      "title": "E1000010",
      "mcc": 3011,
      "status": "Active"
    },
    "srcAmount": 5,
    "srcAmountFull": 5,
    "srcCurrency": "AZN",
    "dstAmount": 5,
    "dstCurrency": "AZN",
    "createTime": "2024-07-30 16:57:36",
    "storedTokens": [
      {
        "id": 5654
      }
    ],
    "trans": [
      {
        "approvalCode": "511369",
        "actionId": "240730-12583839-001drl=",
        "orderId": 10947,
        "terminalId": 41,
        "merchantId": 101,
        "billingStatus": "Normal",
        "isReversal": false,
        "ridByAcquirer": "17850012",
        "ridByPmo": "17850012",
        "regTime": "2024-07-30 16:58:38",
        "clearAmount": 5,
        "clearCcy": "AZN",
        "amount": 5,
        "currency": "AZN",
        "description": "Purchase",
        "phase": "Single",
        "type": "Purchase",
        "pmoResultCode": "1"
      }
    ],
    "cvv2AuthStatus": "Provided",
    "tdsV1AuthStatus": "IneligibleOrder",
    "tdsV2AuthStatus": "Verified",
    "tdsServerUrl": "http://172.21.14.67:1340",
    "authorizedChargeAmount": 5,
    "clearedChargeAmount": 5,
    "clearedRefundAmount": 0,
    "title": "Othub",
    "description": "Testdesc",
    "language": "az",
    "srcToken": {
      "id": 5652,
      "paymentMethod": "Card",
      "role": "Src",
      "status": "Active",
      "regTime": "2024-07-30 16:57:43",
      "entryMode": "ECommerce",
      "displayName": "510307******3118",
      "owner": {},
      "card": {
        "authentication": {
          "needCvv2": false,
          "needTds": false,
          "tranId": "0682c816-a368-4f66-9c27-ea2298b8b2a8",
          "tdsDsTranId": "fd1a1d37-1ec8-4d47-a8cd-6f1d640d8425",
          "timestamp": "2024-07-30 12:57:36",
          "tdsProtocolVer": "2.2.0",
          "cryptType": "Tds",
          "cryptVal": "xgR6+aR8AAAAAAAAAAAAAAAAAAAA",
          "eci": "02",
          "tdsARes": "{\"threeDSServerTransID\":\"0682c816-a368-4f66-9c27-ea2298b8b2a8\",\"acsTransID\":\"ace44ca4-df3d-478d-9553-dd20174169d8\",\"dsTransID\":\"fd1a1d37-1ec8-4d47-a8cd-6f1d640d8425\",\"messageType\":\"ARes\",\"messageVersion\":\"2.2.0\",\"messageExtension\":[{\"name\":\"MesExt2\",\"id\":\"ID2\",\"criticalityIndicator\":false,\"data\":{\"valueOne\":\"value\"}}],\"dsReferenceNumber\":\"DSRefNum\",\"acsReferenceNumber\":\"3DS_LOA_ACS_COPL_020100_00081\",\"acsChallengeMandated\":\"N\",\"acsOperatorID\":\"ACS-V210-KAPITAL-BANK-78858\",\"acsURL\":\"https://acs1test.kapitalbank.az\",\"authenticationType\":\"02\",\"transStatus\":\"C\"}",
          "tdsRReq": "{\"threeDSServerTransID\":\"0682c816-a368-4f66-9c27-ea2298b8b2a8\",\"acsTransID\":\"ace44ca4-df3d-478d-9553-dd20174169d8\",\"dsTransID\":\"fd1a1d37-1ec8-4d47-a8cd-6f1d640d8425\",\"messageType\":\"RReq\",\"messageVersion\":\"2.2.0\",\"authenticationMethod\":\"02\",\"authenticationType\":\"02\",\"authenticationValue\":\"xg************************AA\",\"eci\":\"02\",\"interactionCounter\":\"01\",\"messageCategory\":\"01\",\"transStatus\":\"Y\"}"
        },
        "expiration": "0125",
        "brand": "Mastercard",
        "issuerRid": "5"
      }
    },
    "merchant": {
      "id": 101,
      "rid": "E1000010",
      "title": "E1000010",
      "businessAddress": {
        "country": "AZE",
        "countryA2": "AZ",
        "countryN3": 31
      },
      "trustConsumerPhone": false
    },
    "initiationEnvKind": "Browser",
    "type": {
      "allowVoid": true,
      "hppTranPhase": "Single",
      "secretLength": 6,
      "title": "Single message",
      "rid": "Order_SMS",
      "paymentMethods": [
        "Card"
      ],
      "cardBrands": [
        "Visa",
        "Mastercard"
      ],
      "allowTdsAttempt": false,
      "allowTdsCant": false,
      "allowTdsChallenged": false,
      "allowSurcharge": false,
      "allowTranTypes": [
        "Purchase",
        "Refund",
        "CheckToken"
      ],
      "allowTranPhases": [
        "Single",
        "Prepare"
      ],
      "allowAuthKinds": [
        "Final",
        "Undefined"
      ],
      "allowCofStoreUsages": [
        "Cit",
        "PartialShipment",
        "Instalment",
        "Recurring",
        "UnspecifiedMit",
        "DelayedCharge"
      ],
      "orderClass": "Sale",
      "allowCVV2": true
    },
    "hppCofCapturePurposes": [
      "UnspecifiedMit",
      "Cit",
      "Recurring"
    ],
    "custAttrs": [],
    "reportPubs": {}
  }
}
```

### Payment Statuses
| Status | Description |
| Being prepared | Order is being prepared, no transactions have been executed on it yet. |
| Cancelled | Order has been cancelled by the consumer (before payment). (Order is cancelled by the merchant.) |
| Rejected | Order has been rejected by the PSP (before payment). (Order is rejected by the PSP.) |
| Refused | Consumer has refused to pay for the order (before payment or after unsuccessful payment attempt). (Order is refused by the consumer.) |
| Expired | Order has expired (before payment). (Timeout occurs when executing the order scenario.) |
| Authorized | Order has been authorized.(Authorization transaction is executed.) |
| Partially paid | Order has been partially paid. (Clearing transaction is executed for the part of the order amount.) |
| Fully paid | Order has been fully paid. (Clearing transaction is executed for the full order amount (or several clearing transactions).) |
| Funded | Order has been funded (debit transaction has been executed). The status can be assigned only to the order of the DualStep Transfer Order class. |
| Declined | * AReq and RReq (3DS 2) could not be executed due to rejection by the issuer / error during authentication.  * Operation was declined by PMO |
| Voided | Authorized payment amount under the order is zero. |
| Refunded | Accounted payment amount and the accounted refund amount under the order are equal. |
| Closed | Order has been closed (after payment) |

### Errors
| Error status | Description |
| InvalidAmt | valid amount |
| InvalidRequest | <причина отклонения> |
| InvalidTran | Invalid transaction |
| InvalidTranLink | Invalid transaction linkage |
| TranProhibited | Transaction prohibited |
| ActionAppException | <причина отклонения> |
| CantChooseSettleAcct | Can't choose settlement account |
| PmoIfaceNotFound | PMO interface not found |
| PmoDecline | Transaction declined by PMO: <причина отклонения> |
| PmoUnreachable | Can't reach PMO |
| InvalidCert | Invalid certificate |
| InvalidLogin | Invalid login or password |
| InvalidOrderState | <причина некорректного состояния ордера> |
| InvalidUserSession | Invalid user session |
| NeedChangePwd | Need change password |
| OperationProhibited | Operation prohibited |
| PwdTryLimitExceeded | Password try limit has been exceeded |
| UserSessionExpired | User session expired |
| CofpDecline | Declined by CoF Provider: <причина отклонения> |
| CofpUnreachable | Can't reach CoF Provider |
| InvalidToken | <причина некорректного состояния токена> |
| InvalidAutStatus | Invalid authentication status |
| ConsumerNotFound | Consumer not found |
| InvalidConsumer | Invalid consumer |
| InvalidSecret | Invalid secret code |
| SecretTryLimit | Secret try limit has been exceeded |

#### PmoDecline Codes (Processing Error codes)
| Response Code | Title | Description |
| 0 | None | - |
| 1 | Approved | OK |
| 2 | Approved Partial | Transaction is approved for the partial amount |
| 3 | Approved Purchase Only | Transaction is approved for the Purchase amount; the Cashback amount is not approved |
| 4 | Postponed | Transaction is postponed, it will be processed later |
| 6 | Strong customer authentication required | Strong customer authentication is required for the transaction execution. |
| 7 | Need Checker's confirmation | The checker confirmation is required |
| 8 | Telebank customer already exists | Telebank customer already exists |
| 9 | Should select virtual card product | Virtual card product should be selected |
| 10 | Should select account number | Account number should be selected |
| 11 | Should change PVV | PIN should be changed |
| 12 | Confirm payment precheck | The results of payment verification in the payment online acceptance system should be confirmed |
| 13 | Select bill | Select the bill to be paid |
| 14 | Customer confirmation requested | Customer confirmation is requested |
| 15 | Original transaction not found | Original transaction is not found (for example, while receiving an electronic slip from POS terminal; or an original transaction for the reversal) |
| 16 | Slip already received | Slip has already been received |
| 17 | Personal information input error | Error by entering payment attributes |
| 18 | SMS/EMail dynamic password requested | SMS/Email dynamic password is requested |
| 19 | DPA/CAP dynamic password requested | DPA/CAP dynamic password is requested |
| 20 | Prepaid code not found | Prepaid code is not found |
| 21 | Corresponding account exhausted | Agent bank correspondent account is exhausted |
| 22 | Acquirer limit exceeded | Merchant acquiring limit has already been reached or exceeded |
| 23 | Cutover in process | Cutover is being performed |
| 24 | Dynamic PVV Expired | Dynamic PVV expired |
| 25 | Weak PIN | Weak PIN |
| 26 | External authentication required | External authentication is requested |
| 27 | Additional data required | Additional data is required |
| 29 | Closed account | The account is closed |
| 30 | Blocked | Blocked |
| 40 | Lost card | The card is lost |
| 41 | Stolen card | The card is stolen |
| 49 | Ineligible vendor account | Ineligible vendor account |
| 50 | Unauthorized usage | The card unauthorized usage |
| 51 | Expired card | The card is expired |
| 52 | Invalid card | The card is invalid |
| 53 | Invalid PIN | Invalid PIN |
| 54 | System error | System error |
| 55 | Ineligible transaction | Ineligible transaction |
| 56 | Ineligible account | Ineligible account |
| 57 | Transaction not supported | The transaction is not supported |
| 58 | Restricted card | The card is restricted (the operation is prohibited) |
| 59 | Insufficient funds | There are not enough money on the account |
| 60 | Uses limit exceeded | The card usage limit is exceeded |
| 61 | Withdrawal limit would be exceeded | Withdrawal limit will be exceeded |
| 62 | PIN tries limit was reached | Invalid PIN tries limit is reached |
| 63 | Withdrawal limit already reached | Withdrawal limit is already reached |
| 64 | Credit amount limit | Deposit limit is reached |
| 65 | No statement information | No statement information provided |
| 66 | Statement not available | Statement is not available (prohibited) |
| 67 | Invalid amount | Invalid amount |
| 68 | External decline | Transaction is declined by the external host |
| 69 | No sharing | The card is not serviced at the terminal |
| 71 | Contact card issuer | Contact the issuer |
| 72 | Destination not available | The authorizer is not available |
| 73 | Routing error | Routing error |
| 74 | Format error | Format error |
| 75 | External decline special condition | The transaction is declined by the external host by special condition (the card owner is suspected of fraud) |
| 80 | Bad CVV | Invalid CVV |
| 81 | Bad CVV2 | Invalid CVV2 |
| 82 | Invalid transaction | The transaction with such attributes is prohibited |
| 83 | PIN tries limit was exceeded | Bad PIN tries limit is already exceeded |
| 84 | Bad CAVV | Invalid 3D Secure Cardholder Authentication Verification Value |
| 85 | Bad ARQC | Invalid cryptogram of EMC card application |
| 90 | Approve administrative card operation inside window | Operation by the administrative card in the window is approved |
| 91 | Approve administrative card operation outside of window | Operation by the administrative card out of the window is approved |
| 92 | Approve administrative card operation | Operation by the administrative card is approved |
| 93 | Should select card | Card should be selected |
| 94 | Confirm Issuer Fee | Issuer fee confirmation is required |
| 95 | Insufficient cash | Insufficient funds |
| 96 | Approved frictionless | Approved as Frictionless |
| 98 | Invalid merchant | Invalid merchant |