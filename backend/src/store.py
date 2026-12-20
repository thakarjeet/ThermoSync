import copy
import json
import os
import tempfile
import threading
from abc import ABC, abstractmethod
from decimal import Decimal
from pathlib import Path


class StoreError(Exception):
    pass


class StoreConflict(StoreError):
    pass


class Store(ABC):
    @abstractmethod
    def get(self, pk, sk):
        raise NotImplementedError

    @abstractmethod
    def put(self, item, expected_rev=None):
        raise NotImplementedError

    @abstractmethod
    def query(self, pk, sk_prefix=""):
        raise NotImplementedError

    @abstractmethod
    def batch_get(self, keys):
        raise NotImplementedError

    @abstractmethod
    def transact(self, operations):
        raise NotImplementedError


def _key(item):
    pk, sk = item.get("pk"), item.get("sk")
    if not isinstance(pk, str) or not pk or not isinstance(sk, str) or not sk:
        raise ValueError("Store items require non-empty string pk and sk values.")
    return pk, sk


def _next_item(item, current, expected_rev):
    updated = copy.deepcopy(item)
    if expected_rev is not None:
        actual = current.get("rev", 0) if current else 0
        if actual != expected_rev:
            raise StoreConflict("The item revision has changed.")
        updated["rev"] = actual + 1
    elif current:
        updated["rev"] = current.get("rev", 0) + 1
    else:
        updated["rev"] = max(1, int(updated.get("rev", 0)))
    return updated


def _validate_operations(operations):
    seen = set()
    for operation in operations:
        if not isinstance(operation, dict):
            raise ValueError("Each transaction operation must be an object.")
        action = operation.get("action", "put")
        target = operation.get("item") if action == "put" else operation.get("key")
        if action not in ("put", "delete") or not isinstance(target, dict):
            raise ValueError("Each transaction operation requires a valid item or key.")
        key = _key(target)
        if key in seen:
            raise ValueError("A transaction cannot write the same item twice.")
        seen.add(key)


class MemoryStore(Store):
    def __init__(self):
        self._items = {}
        self._lock = threading.RLock()

    def get(self, pk, sk):
        with self._lock:
            item = self._items.get((pk, sk))
            return copy.deepcopy(item) if item else None

    def put(self, item, expected_rev=None):
        key = _key(item)
        with self._lock:
            updated = _next_item(item, self._items.get(key), expected_rev)
            self._items[key] = updated
            return copy.deepcopy(updated)

    def query(self, pk, sk_prefix=""):
        with self._lock:
            items = [
                item for (item_pk, sk), item in self._items.items()
                if item_pk == pk and sk.startswith(sk_prefix)
            ]
            return copy.deepcopy(sorted(items, key=lambda item: item["sk"]))

    def batch_get(self, keys):
        with self._lock:
            return [
                copy.deepcopy(self._items[(key["pk"], key["sk"])])
                for key in keys
                if (key["pk"], key["sk"]) in self._items
            ]

    def transact(self, operations):
        prepared = []
        _validate_operations(operations)
        with self._lock:
            for operation in operations:
                action = operation.get("action", "put")
                item = operation.get("item") if action == "put" else operation["key"]
                key = _key(item)
                current = self._items.get(key)
                if action == "delete":
                    expected_rev = operation.get("expected_rev")
                    actual = current.get("rev", 0) if current else 0
                    if expected_rev is not None and actual != expected_rev:
                        raise StoreConflict("The item revision has changed.")
                    prepared.append((action, key, None))
                else:
                    prepared.append(
                        (
                            action,
                            key,
                            _next_item(item, current, operation.get("expected_rev")),
                        )
                    )
            for action, key, item in prepared:
                if action == "delete":
                    self._items.pop(key, None)
                else:
                    self._items[key] = item
            return copy.deepcopy([item for action, _, item in prepared if action == "put"])


class FileStore(MemoryStore):
    def __init__(self, path=None):
        default_path = Path(__file__).resolve().parents[1] / ".data" / "store.json"
        self.path = Path(path) if path else default_path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        try:
            payload = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            payload = []
        except (json.JSONDecodeError, OSError) as error:
            raise StoreError(f"Could not read the file store at {self.path}.") from error
        self._items = {}
        for item in payload:
            key = _key(item)
            self._items[key] = item

    def _persist(self):
        payload = json.dumps(
            list(self._items.values()), ensure_ascii=False, separators=(",", ":")
        )
        temporary_path = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=self.path.parent,
                prefix=f".{self.path.name}.",
                suffix=".tmp",
                delete=False,
            ) as temporary:
                temporary_path = Path(temporary.name)
                temporary.write(payload)
                temporary.flush()
                os.fsync(temporary.fileno())
            try:
                os.replace(temporary_path, self.path)
            except PermissionError:
                # Windows may reject replacing an existing file even when the
                # directory permits it. Write the finalized payload directly.
                with self.path.open("w", encoding="utf-8") as destination:
                    destination.write(payload)
                    destination.flush()
                    os.fsync(destination.fileno())
                temporary_path.unlink(missing_ok=True)
        except OSError as error:
            if temporary_path and temporary_path.exists():
                try:
                    temporary_path.unlink()
                except OSError:
                    pass
            raise StoreError(f"Could not persist the file store at {self.path}.") from error

    def put(self, item, expected_rev=None):
        with self._lock:
            previous = copy.deepcopy(self._items)
            updated = super().put(item, expected_rev)
            try:
                self._persist()
            except StoreError:
                self._items = previous
                raise
            return updated

    def transact(self, operations):
        with self._lock:
            previous = copy.deepcopy(self._items)
            updated = super().transact(operations)
            try:
                self._persist()
            except StoreError:
                self._items = previous
                raise
            return updated


class DynamoStore(Store):
    def __init__(self, table_name, endpoint_url=None, region_name=None):
        import boto3
        import os

        local_credentials = {}
        if endpoint_url:
            local_credentials = {
                "aws_access_key_id": os.getenv("AWS_ACCESS_KEY_ID", "local"),
                "aws_secret_access_key": os.getenv(
                    "AWS_SECRET_ACCESS_KEY", "local"
                ),
            }

        resource = boto3.resource(
            "dynamodb",
            endpoint_url=endpoint_url,
            region_name=region_name or os.getenv("AWS_REGION") or "ap-south-1",
            **local_credentials,
        )
        self.table = resource.Table(table_name)
        self.client = self.table.meta.client
        if endpoint_url:
            self._ensure_local_table()

    def _ensure_local_table(self):
        try:
            self.table.load()
            return
        except self.client.exceptions.ResourceNotFoundException:
            pass

        self.client.create_table(
            TableName=self.table.name,
            AttributeDefinitions=[
                {"AttributeName": "pk", "AttributeType": "S"},
                {"AttributeName": "sk", "AttributeType": "S"},
                {"AttributeName": "gsi1pk", "AttributeType": "S"},
                {"AttributeName": "gsi1sk", "AttributeType": "S"},
            ],
            KeySchema=[
                {"AttributeName": "pk", "KeyType": "HASH"},
                {"AttributeName": "sk", "KeyType": "RANGE"},
            ],
            GlobalSecondaryIndexes=[
                {
                    "IndexName": "gsi1",
                    "KeySchema": [
                        {"AttributeName": "gsi1pk", "KeyType": "HASH"},
                        {"AttributeName": "gsi1sk", "KeyType": "RANGE"},
                    ],
                    "Projection": {"ProjectionType": "ALL"},
                }
            ],
            BillingMode="PAY_PER_REQUEST",
        )
        self.table.wait_until_exists()
        self.client.update_time_to_live(
            TableName=self.table.name,
            TimeToLiveSpecification={"Enabled": True, "AttributeName": "ttl"},
        )

    def get(self, pk, sk):
        result = self.table.get_item(
            Key={"pk": pk, "sk": sk}, ConsistentRead=True
        )
        return _plain_value(result.get("Item"))

    def put(self, item, expected_rev=None):
        pk, sk = _key(item)
        current = self.get(pk, sk)
        updated = _next_item(item, current, expected_rev)
        request = {"Item": _dynamo_safe_value(updated)}
        if expected_rev is not None:
            request.update(
                ConditionExpression="attribute_not_exists(pk) OR rev = :expected",
                ExpressionAttributeValues={":expected": expected_rev},
            )
        try:
            self.table.put_item(**request)
        except Exception as error:
            if _is_conditional_failure(error):
                raise StoreConflict("The item revision has changed.") from error
            raise
        return updated

    def query(self, pk, sk_prefix=""):
        from boto3.dynamodb.conditions import Key

        if pk == "COLLEGE_INDEX":
            condition = Key("gsi1pk").eq("COLLEGES")
            if sk_prefix:
                condition &= Key("gsi1sk").begins_with(sk_prefix)
            index_name = "gsi1"
            sort_key = "gsi1sk"
        else:
            condition = Key("pk").eq(pk)
            if sk_prefix:
                condition &= Key("sk").begins_with(sk_prefix)
            index_name = None
            sort_key = "sk"
        items = []
        request = {"KeyConditionExpression": condition}
        if index_name:
            request["IndexName"] = index_name
        else:
            request["ConsistentRead"] = True
        while True:
            result = self.table.query(**request)
            items.extend(_plain_value(result.get("Items", [])))
            last_key = result.get("LastEvaluatedKey")
            if not last_key:
                return sorted(items, key=lambda item: item.get(sort_key, ""))
            request["ExclusiveStartKey"] = last_key

    def batch_get(self, keys):
        from boto3.dynamodb.types import TypeDeserializer, TypeSerializer

        serializer = TypeSerializer()
        deserializer = TypeDeserializer()
        results = []
        for offset in range(0, len(keys), 100):
            serialized_keys = [
                {name: serializer.serialize(value) for name, value in key.items()}
                for key in keys[offset : offset + 100]
            ]
            request_items = {
                self.table.name: {
                    "Keys": serialized_keys,
                    "ConsistentRead": True,
                }
            }
            retries = 0
            while request_items:
                result = self.client.batch_get_item(RequestItems=request_items)
                results.extend(
                    _plain_value({
                        name: deserializer.deserialize(value)
                        for name, value in item.items()
                    })
                    for item in result.get("Responses", {}).get(self.table.name, [])
                )
                request_items = result.get("UnprocessedKeys", {})
                retries += 1
                if request_items and retries >= 5:
                    raise StoreError("DynamoDB left batch keys unprocessed after five attempts.")
        return results

    def transact(self, operations):
        from boto3.dynamodb.types import TypeSerializer

        if not operations:
            return []
        if len(operations) > 100:
            raise ValueError("DynamoDB transactions cannot exceed 100 operations.")
        _validate_operations(operations)
        serializer = TypeSerializer()
        requests = []
        updated_items = []
        for operation in operations:
            action = operation.get("action", "put")
            item = operation.get("item") if action == "put" else operation["key"]
            _key(item)
            expected_rev = operation.get("expected_rev")
            current = self.get(item["pk"], item["sk"])
            if action == "delete":
                transact_request = {
                    "Delete": {
                        "TableName": self.table.name,
                        "Key": {
                            name: serializer.serialize(value)
                            for name, value in item.items()
                        },
                    }
                }
                updated_items.append(None)
            else:
                updated = _next_item(item, current, expected_rev)
                transact_request = {
                    "Put": {
                        "TableName": self.table.name,
                        "Item": {
                            name: serializer.serialize(_dynamo_safe_value(value))
                            for name, value in updated.items()
                        },
                    }
                }
                updated_items.append(updated)
            if expected_rev is not None:
                inner_request = transact_request["Put"] if action == "put" else transact_request["Delete"]
                inner_request.update(
                    {
                        "ConditionExpression": "attribute_not_exists(pk) OR rev = :expected",
                        "ExpressionAttributeValues": {
                            ":expected": serializer.serialize(
                                _dynamo_safe_value(expected_rev)
                            )
                        },
                    }
                )
            requests.append(transact_request)
        try:
            self.client.transact_write_items(TransactItems=requests)
        except Exception as error:
            if _is_conditional_failure(error):
                raise StoreConflict("The item revision has changed.") from error
            raise
        return updated_items


def create_store(mode=None, file_path=None, table_name=None, endpoint_url=None):
    mode = mode or os.getenv("THERMOSYNC_STORE", "memory")
    if mode == "memory":
        return MemoryStore()
    if mode == "file":
        return FileStore(file_path)
    if mode == "dynamodb":
        configured_table = table_name or os.getenv("THERMOSYNC_TABLE", "").strip()
        if not configured_table:
            raise ValueError("THERMOSYNC_TABLE is required when using DynamoDB.")
        configured_endpoint = (
            endpoint_url
            or os.getenv("DYNAMODB_ENDPOINT", "").strip()
            or os.getenv("THERMOSYNC_DYNAMODB_ENDPOINT", "").strip()
        )
        if not configured_endpoint:
            configured_endpoint = "http://dynamodb-local:8000"
        return DynamoStore(
            configured_table,
            endpoint_url=configured_endpoint,
            region_name=os.getenv("AWS_REGION"),
        )
    raise ValueError(f"Unknown THERMOSYNC_STORE backend: {mode}")


def _is_conditional_failure(error):
    response = getattr(error, "response", {})
    code = response.get("Error", {}).get("Code")
    return code in ("ConditionalCheckFailedException", "TransactionCanceledException")


def _dynamo_safe_value(value):
    if isinstance(value, float):
        return Decimal(str(value))
    if isinstance(value, list):
        return [_dynamo_safe_value(item) for item in value]
    if isinstance(value, dict):
        return {key: _dynamo_safe_value(item) for key, item in value.items()}
    return value


def _plain_value(value):
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    if isinstance(value, list):
        return [_plain_value(item) for item in value]
    if isinstance(value, dict):
        return {key: _plain_value(item) for key, item in value.items()}
    return value
