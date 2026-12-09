"""Observation O1: what an old Protobuf reader sees after a field is renamed.

Backs the scenario "The reviews that got cheaper". Run with any Python that has
the `protobuf` package (tested with protobuf 7.36.2, Python 3.12):

    python interim/observations/protobuf_rename_default.py

It builds three versions of a small RouteTask message with no .proto files and
no protoc. It writes a message with one version and reads it back with v1.

  v1            floor = field 3, declared default 1 (the reader pi-route has)
  v2-renumbered min_tier = field 7, field 3 reserved (what policy-service 2.0 did)
  v2-same-num   min_tier = field 3 (a pure rename, as a control)
"""

from google.protobuf import descriptor_pb2, descriptor_pool, json_format, message_factory, unknown_fields
from google.protobuf.internal import api_implementation
import google.protobuf

F = descriptor_pb2.FieldDescriptorProto


def route_task_class(fields, reserved=()):
    """Build a RouteTask message class in its own pool (proto2, so defaults can be declared)."""
    fdp = descriptor_pb2.FileDescriptorProto(name="route_task.proto", package="copperline", syntax="proto2")
    msg = fdp.message_type.add(name="RouteTask")
    for name, number, ftype, default in fields:
        f = msg.field.add(name=name, number=number, type=ftype, label=F.LABEL_OPTIONAL)
        if default is not None:
            f.default_value = default
    for number in reserved:
        msg.reserved_range.add(start=number, end=number + 1)
    pool = descriptor_pool.DescriptorPool()
    pool.AddSerializedFile(fdp.SerializeToString())
    return message_factory.GetMessageClass(pool.FindMessageTypeByName("copperline.RouteTask"))


V1 = route_task_class([
    ("task_id", 1, F.TYPE_INT64, None),
    ("kind", 2, F.TYPE_STRING, None),
    ("floor", 3, F.TYPE_INT32, "1"),          # v1 reader: no floor means tier 1
])
V2_RENUMBERED = route_task_class([
    ("task_id", 1, F.TYPE_INT64, None),
    ("kind", 2, F.TYPE_STRING, None),
    ("min_tier", 7, F.TYPE_INT32, None),
    ("requested_by", 8, F.TYPE_STRING, None),
], reserved=(3,))
V2_SAME_NUMBER = route_task_class([
    ("task_id", 1, F.TYPE_INT64, None),
    ("kind", 2, F.TYPE_STRING, None),
    ("min_tier", 3, F.TYPE_INT32, None),
    ("requested_by", 8, F.TYPE_STRING, None),
])


def read_with_v1(label, writer_msg):
    data = writer_msg.SerializeToString()
    reader = V1()
    try:
        reader.ParseFromString(data)
    except Exception as exc:  # we expect no error; print it if one ever happens
        print(f"{label}: ERROR {type(exc).__name__}: {exc}")
        return
    unknown = [f.field_number for f in unknown_fields.UnknownFieldSet(reader)]
    print(f"{label}: parsed OK, no error")
    print(f"    floor = {reader.floor}   HasField('floor') = {reader.HasField('floor')}")
    print(f"    field numbers the v1 reader did not know (kept, never read): {unknown}")


print(f"protobuf {google.protobuf.__version__}, implementation: {api_implementation.Type()}")
print()

read_with_v1("1. v1 writer, floor=3 -> v1 reader", V1(task_id=900101, kind="review", floor=3))
read_with_v1("2. v2 writer (min_tier moved to field 7), min_tier=3 -> v1 reader",
             V2_RENUMBERED(task_id=900102, kind="review", min_tier=3, requested_by="payments"))
read_with_v1("3. v2 writer (min_tier kept field 3), min_tier=3 -> v1 reader",
             V2_SAME_NUMBER(task_id=900103, kind="review", min_tier=3, requested_by="payments"))

print()
v2_json = json_format.MessageToJson(V2_RENUMBERED(task_id=900104, kind="plan", min_tier=3))
print("4. the same v2 task as Protobuf JSON:", v2_json.replace("\n", " "))
try:
    json_format.Parse(v2_json, V1())
    print("    strict JSON parse into v1: parsed OK")
except json_format.ParseError as exc:
    print(f"    strict JSON parse into v1: ParseError: {exc}")
lenient = json_format.Parse(v2_json, V1(), ignore_unknown_fields=True)
print(f"    JSON parse into v1 with ignore_unknown_fields=True: floor = {lenient.floor}, "
      f"HasField('floor') = {lenient.HasField('floor')}")
